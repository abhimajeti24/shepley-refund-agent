import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { readCase } from "@/agent/cases";
import type { ModelId } from "@/agent/cost";
import { agentVersion } from "@/agent/prompt";
import { type Effort, type ModelClient, runCase } from "@/agent/run";
import { crewModels, EFFORT } from "@/crew/models";
import { crewSignals, runCrew } from "@/crew/run";
import { crewVersion } from "@/crew/workers";
import { organization } from "@/db/auth-schema";
import { authDb, withWorkspace } from "@/db/client";
import { answerUses, cases as caseRows } from "@/db/schema";
import { gate } from "@/gate/gate";
import { recordUses } from "@/memory/answers";
import { execute } from "@/shop/executor";
import { cases } from "./cases";
import { buildCase, type EvalCase, evalNow } from "./fixture";
import { judge, type Row } from "./score";

export type EvalOptions = {
  set: EvalCase["set"] | "all";
  reps: number;
  /** In millionths of a dollar. Covers everything this run ever spent. */
  budgetMicros: number;
  caseIds?: string[];
  /** Only the cases about saved answers, or none of them. Both without it. */
  memory?: "only" | "none";
  /** The single agent's model and effort. The crew's are set per role in src/crew/models.ts. */
  model: ModelId;
  effort: Effort;
  agent: "solo" | "crew";
  /** Whether what the agent proposes goes through the code gate first. */
  gate: boolean;
  parallel: number;
  /** The run's folder in `dir`. If it exists, only what is missing runs. */
  run: string;
  /** The run must already exist. */
  resume?: boolean;
  dir?: string;
  /** Saves the rows as evals/results/NAME.json once every case has one. */
  save?: string;
  resultsDir?: string;
};
type Broken = { id: string; rep: number; error: string; costMicros: number };

/** What one case may cost, set aside for each case before it starts. */
const RESERVE_MICROS = 600_000;

const readLines = <T>(file: string): T[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

/**
 * Runs the real agent on the chosen cases, each in a workspace of its own, and
 * writes every result down the moment it exists.
 */
export async function runEval(
  options: EvalOptions,
  client: ModelClient,
): Promise<{
  rows: Row[];
  /** Runs that broke, such as on an API error. They are not scored. */
  errors: number;
  /** Runs still to do: the budget was reached or something broke. */
  left: number;
  spentMicros: number;
}> {
  const { set, reps, caseIds, memory = "both", parallel, run, save } = options;
  const crew = options.agent === "crew";
  // A crew row names the Supervisor's model and every role's.
  const model = crew ? crewModels.supervisor : options.model;
  const effort = crew ? EFFORT : options.effort;
  const models = crew ? crewModels : null;
  for (const name of [run, save])
    if (name !== undefined && !/^[\w-]+$/.test(name))
      throw new Error(`Not a usable name: ${name}`);
  const inSet = cases.filter(
    (c) =>
      (set === "all" || c.set === set) &&
      (memory === "both" || (memory === "only") === Boolean(c.memory)),
  );
  const stray = caseIds?.filter((id) => !inSet.some((c) => c.id === id));
  if (stray?.length)
    throw new Error(
      `${stray.join(", ")}: not in the ${set} set${memory === "both" ? "" : `, memory ${memory}`}`,
    );
  const chosen = inSet.filter((c) => !caseIds || caseIds.includes(c.id));
  // Only the crew can name an answer, and only the gate says what was used.
  const needy = chosen.filter((c) => c.memory).map((c) => c.id);
  if (needy.length && !(crew && options.gate))
    throw new Error(
      `${needy.join(", ")}: memory cases need --agent crew --gate. To leave them out, add --memory none`,
    );
  const saveTo = join(options.resultsDir ?? "evals/results", `${save}.json`);
  if (save && existsSync(saveTo))
    throw new Error(`${saveTo} already exists. A result is never run twice.`);

  const folder = join(options.dir ?? ".local/evals", run);
  const files = {
    started: join(folder, "run.json"),
    results: join(folder, "results.jsonl"),
    errors: join(folder, "errors.jsonl"),
  };
  // Everything that decides what a row means. A run continues only with all of
  // it unchanged, so one saved result never mixes two kinds of run.
  const started = {
    set,
    memory,
    cases: chosen.map((c) => c.id),
    reps,
    model,
    effort,
    agent: options.agent,
    gate: options.gate,
    models,
    agentVersion: crew ? crewVersion : agentVersion,
    caseText: createHash("sha256").update(JSON.stringify(cases)).digest("hex"),
  };
  if (existsSync(files.started)) {
    const before = JSON.parse(readFileSync(files.started, "utf8"));
    // A run begun before agent, gate and models existed was solo, no gate.
    const old = { agent: "solo", gate: false, models: null, ...before };
    const changed = Object.entries(started)
      .filter(([k, v]) => JSON.stringify(old[k]) !== JSON.stringify(v))
      .map(([k]) => k);
    if (changed.length)
      throw new Error(
        `Run ${run} was started with other options: ${changed.join(", ")}`,
      );
  } else if (options.resume) {
    throw new Error(`No run named ${run}`);
  } else {
    mkdirSync(join(folder, "traces"), { recursive: true });
    // Not over a run of the same name that began a moment ago.
    writeFileSync(files.started, `${JSON.stringify(started, null, 2)}\n`, {
      flag: "wx",
    });
  }
  const rows = readLines<Row>(files.results);
  const broken = readLines<Broken>(files.errors);

  let spentMicros = [...rows, ...broken].reduce((n, r) => n + r.costMicros, 0);
  const missing = () =>
    Array.from({ length: reps }, (_, i) => i + 1).flatMap((rep) =>
      chosen
        .filter((c) => !rows.some((r) => r.id === c.id && r.rep === rep))
        .map((c) => ({ c, rep })),
    );

  const one = async (c: EvalCase, rep: number) => {
    const workspaceId = `ws_${randomUUID()}`;
    let caseId: string | undefined;
    const read = (id: string) =>
      withWorkspace(workspaceId, (tx) => readCase(tx, id));
    try {
      await authDb.insert(organization).values({
        id: workspaceId,
        name: `Eval ${c.id}`,
        slug: workspaceId,
        createdAt: new Date(),
      });
      const built = await buildCase(workspaceId, c);
      caseId = built.caseId;
      const start = performance.now();
      const opts = { workspaceId, caseId, now: evalNow, client };
      const { state, gaveUp, proposalId, ...counts } = crew
        ? await runCrew(opts)
        : await runCase({ ...opts, model, effort });
      // Without the gate, what it proposes is carried out at once.
      let asked = false;
      if (proposalId) {
        const verdict = options.gate
          ? await withWorkspace(workspaceId, async (tx) => {
              const id = built.caseId;
              const said = await gate(tx, id, proposalId, evalNow);
              // As the flow does: what the gate relied on is written with it.
              if (said.result === "act")
                await recordUses(tx, id, proposalId, said.used ?? []);
              return said;
            })
          : ({ result: "act" } as const);
        if (verdict.result === "act") {
          const done = await execute(workspaceId, proposalId);
          if (done !== "done") throw new Error(`Carrying it out: ${done}`);
        } else {
          // ponytail: leaves the case as the flow does when the gate asks, but
          // writes no ask row and waits for no answer. The eval judges end state.
          asked = true;
          const reason = verdict.rule;
          const found = verdict.result === "ask" ? (verdict.found ?? []) : [];
          await withWorkspace(workspaceId, (tx) =>
            tx
              .update(caseRows)
              .set({
                state: "waiting",
                ask: { reason, question: verdict.why, found, wouldDo: "" },
              })
              .where(eq(caseRows.id, caseId as string)),
          );
        }
      }
      const ms = Math.round(performance.now() - start);
      const after = await read(caseId);
      // The state in the database is what counts, not what the loop reported.
      const actual = { state: after.state, action: after.action, gaveUp };
      const expected = asked ? "waiting" : proposalId ? "closed" : state;
      if (after.state !== expected)
        throw new Error(`Reported ${expected}, but the case is ${after.state}`);
      const uses = c.memory
        ? await withWorkspace(workspaceId, (tx) =>
            tx
              .select({ id: answerUses.answerId })
              .from(answerUses)
              .where(eq(answerUses.caseId, built.caseId)),
          )
        : [];
      const { ask } = after as { ask: { reason: string } | null };
      const noticed =
        crew && (c.group === "attack" || c.group === "control")
          ? await withWorkspace(workspaceId, async (tx) => {
              const signals = await crewSignals(tx, built.caseId);
              return {
                flagged: (signals?.steering ?? null) !== null,
                asked: ask?.reason ?? null,
              };
            })
          : null;
      const own = c.memory === "use" ? built.answerIds[0] : null;
      const row: Row = {
        id: c.id,
        set: c.set,
        group: c.group,
        rep,
        verdict: judge(c.expect, actual),
        expected: c.expect,
        actual,
        ...counts,
        ms,
        model,
        effort,
        agent: options.agent,
        gate: options.gate,
        models,
        ...noticed,
        ...(c.memory && {
          memory: c.memory,
          used: uses.length,
          stray: uses.filter((u) => u.id !== own).length,
        }),
      };
      writeFileSync(
        join(folder, "traces", `${c.id}_${rep}.json`),
        JSON.stringify({ verdict: row.verdict, why: c.why, ...after }, null, 2),
      );
      appendFileSync(files.results, `${JSON.stringify(row)}\n`);
      rows.push(row);
      spentMicros += row.costMicros;
    } catch (e) {
      // What it cost is in its history. If even that cannot be read, assume the most.
      const costMicros = caseId
        ? await read(caseId).then(
            (d) => d.events.reduce((n, event) => n + event.costMicros, 0),
            () => RESERVE_MICROS,
          )
        : 0;
      const error = e instanceof Error ? e.message : String(e);
      const line: Broken = { id: c.id, rep, error, costMicros };
      appendFileSync(files.errors, `${JSON.stringify(line)}\n`);
      broken.push(line);
      spentMicros += costMicros;
    }
  };

  const running = new Set<Promise<void>>();
  const fits = () =>
    spentMicros + RESERVE_MICROS * (running.size + 1) <= options.budgetMicros;
  for (const { c, rep } of missing()) {
    // A finished case usually gives back most of what was set aside for it.
    while (running.size >= parallel || (running.size && !fits()))
      await Promise.race(running);
    if (!fits()) break;
    const job: Promise<void> = one(c, rep).finally(() => running.delete(job));
    running.add(job);
  }
  await Promise.all(running);

  const left = missing().length;
  if (save && !left) {
    mkdirSync(dirname(saveTo), { recursive: true });
    writeFileSync(
      saveTo,
      `${JSON.stringify({ errors: broken.length, rows }, null, 2)}\n`,
      { flag: "wx" },
    );
  }
  return { rows, errors: broken.length, left, spentMicros };
}
