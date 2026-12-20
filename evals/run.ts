import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readCase } from "@/agent/cases";
import type { ModelId } from "@/agent/cost";
import { agentVersion } from "@/agent/prompt";
import { type Effort, type ModelClient, runCase } from "@/agent/run";
import { organization } from "@/db/auth-schema";
import { authDb, withWorkspace } from "@/db/client";
import { cases } from "./cases";
import { buildCase, type EvalCase, evalNow } from "./fixture";
import { judge, type Row } from "./score";

export type EvalOptions = {
  set: EvalCase["set"] | "all";
  reps: number;
  /** In millionths of a dollar. Covers everything this run ever spent. */
  budgetMicros: number;
  caseIds?: string[];
  model: ModelId;
  effort: Effort;
  parallel: number;
  /** The run's folder in `dir`. If it exists, only what is missing runs. */
  run: string;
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
  const { set, reps, caseIds, model, effort, parallel, run, save } = options;
  for (const name of [run, save])
    if (name !== undefined && !/^[\w-]+$/.test(name))
      throw new Error(`Not a usable name: ${name}`);
  const inSet = cases.filter((c) => set === "all" || c.set === set);
  const stray = caseIds?.filter((id) => !inSet.some((c) => c.id === id));
  if (stray?.length)
    throw new Error(`${stray.join(", ")}: not in the ${set} set`);
  const chosen = inSet.filter((c) => !caseIds || caseIds.includes(c.id));

  const folder = join(options.dir ?? ".local/evals", run);
  const files = {
    results: join(folder, "results.jsonl"),
    errors: join(folder, "errors.jsonl"),
  };
  mkdirSync(join(folder, "traces"), { recursive: true });
  const rows = readLines<Row>(files.results);
  const broken = readLines<Broken>(files.errors);
  for (const [key, value] of Object.entries({ model, effort, agentVersion }))
    if (rows.some((r) => r[key as keyof Row] !== value))
      throw new Error(`Run ${run} has results with another ${key}`);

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
      caseId = await buildCase(workspaceId, c);
      const start = performance.now();
      const { state, gaveUp, ...counts } = await runCase({
        workspaceId,
        caseId,
        now: evalNow,
        client,
        model,
        effort,
      });
      const ms = Math.round(performance.now() - start);
      const after = await read(caseId);
      // The state in the database is what counts, not what the loop reported.
      const actual = { state: after.state, action: after.action, gaveUp };
      if (after.state !== state)
        throw new Error(`Reported ${state}, but the case is ${after.state}`);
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
    const results = options.resultsDir ?? "evals/results";
    mkdirSync(results, { recursive: true });
    writeFileSync(
      join(results, `${save}.json`),
      `${JSON.stringify({ errors: broken.length, rows }, null, 2)}\n`,
    );
  }
  return { rows, errors: broken.length, left, spentMicros };
}
