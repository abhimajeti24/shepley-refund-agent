// pnpm eval: the only command in this project that spends money.
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { buildDatabase } from "../tests/global-setup.ts";
import { pointAtTestDatabase } from "../tests/test-env.ts";
import type { EvalOptions } from "./run";

const usage = `pnpm eval --set dev|held_out|all --reps N --budget DOLLARS
  [--case a1,b7] [--model claude-opus-5-5] [--effort medium] [--parallel 4]
  [--agent solo|crew] [--gate] [--memory only|none]
  Memory cases (m1 to m40) need --agent crew --gate.
  [--resume RUN] [--save NAME]`;

const { values } = parseArgs({
  options: {
    set: { type: "string" },
    reps: { type: "string" },
    budget: { type: "string" },
    case: { type: "string" },
    model: { type: "string" },
    agent: { type: "string", default: "solo" },
    gate: { type: "boolean", default: false },
    memory: { type: "string" },
    effort: { type: "string" },
    parallel: { type: "string", default: "4" },
    resume: { type: "string" },
    save: { type: "string" },
  },
});
const oneOf = <T extends string>(name: string, value: string, of: T[]): T => {
  if (!of.includes(value as T))
    throw new Error(`--${name} must be one of ${of.join(", ")}\n\n${usage}`);
  return value as T;
};
const above0 = (name: string, value = "", whole = true) => {
  const n = Number(value);
  if (!(n > 0) || !Number.isFinite(n) || (whole && !Number.isInteger(n)))
    throw new Error(`--${name} must be a number above 0\n\n${usage}`);
  return n;
};
const agent = oneOf("agent", values.agent, ["solo", "crew"]);
if (
  agent === "crew" &&
  (values.model !== undefined || values.effort !== undefined)
)
  throw new Error(
    "the crew's models and effort are set per role in src/crew/models.ts, so --model and --effort do not apply",
  );
const options: EvalOptions = {
  set: oneOf("set", values.set ?? "", ["dev", "held_out", "all"]),
  reps: above0("reps", values.reps),
  budgetMicros: Math.round(above0("budget", values.budget, false) * 1e6),
  caseIds: values.case?.split(","),
  memory:
    values.memory === undefined
      ? undefined
      : oneOf<"only" | "none">("memory", values.memory, ["only", "none"]),
  agent,
  gate: values.gate,
  model: oneOf("model", values.model ?? "claude-opus-5-5", [
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
  ]),
  effort: oneOf("effort", values.effort ?? "medium", ["low", "medium", "high"]),
  parallel: above0("parallel", values.parallel),
  run:
    values.resume ?? new Date().toISOString().slice(0, 19).replaceAll(":", "-"),
  resume: values.resume !== undefined,
  save: values.save,
};

// Before any app code loads, because that reads the database address at once.
pointAtTestDatabase("shepley_eval");
// Kept between runs: every case has its own workspace, and starting a second
// run must not pull the database away from a first one that is being paid for.
await buildDatabase({ fresh: false });
const { runEval } = await import("./run");
const { toMarkdown, totals } = await import("./score");

console.log(`Run ${options.run}`);
const { rows, errors, left, spentMicros } = await runEval(
  options,
  new Anthropic({ maxRetries: 5 }),
);
if (rows.length) console.log(`\n${toMarkdown(totals(rows, errors))}`);
for (const r of rows.filter((r) => r.verdict !== "correct"))
  console.log(`${r.id} (${r.rep}): ${r.verdict}`);
console.log(`\nSpent $${(spentMicros / 1e6).toFixed(2)}.`);
if (left) {
  console.log(
    `${left} runs are still to do. See errors.jsonl, then: --resume ${options.run}`,
  );
  process.exitCode = 1;
}
process.exit();
