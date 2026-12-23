import Anthropic from "@anthropic-ai/sdk";
import { and, count, desc, eq } from "drizzle-orm";
import { createHook, getStepMetadata, sleep } from "workflow";
import {
  type ModelClient,
  RecordingOver,
  replayClient,
  runCase,
} from "@/agent/run";
import type { Ask } from "@/agent/tools";
import { changedSince, openAsk } from "@/asks/asks";
import { type CrewTurn, parse } from "@/crew/call";
import { IntakeForm } from "@/crew/forms";
import { type Note, noted } from "@/crew/noted";
import { CANNOT_READ, crewSignals, runCrew } from "@/crew/run";
import { type Tx, withWorkspace } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  proposals,
} from "@/db/schema";
import { type GateResult, gate, UNREAD, warning } from "@/gate/gate";
import { recordUses } from "@/memory/answers";
import { kinds, type OpenQuestion } from "@/memory/questions";
import type { Proposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { stopped } from "@/shop/stop";

// What the single agent runs on, for the cases it started.
const MODEL = "claude-opus-5-5";
const EFFORT = "medium";
/** How long a person has to stop an action before it goes out. */
const UNDO = "5s";

/** A question for a person, before it is stored. */
type Question = {
  proposalId: string | null;
  rule: string;
  question: string;
  found: string[];
  wouldDo: string;
  open?: OpenQuestion[];
};
/** What the run does next. */
type Next =
  | { work: true }
  | { proposalId: string }
  | { ask: Question }
  | { execute: string; askId: string | null }
  | { broken: string | null };
type End = "closed" | "taken_over" | "in_doubt" | "gone";

/**
 * One case from its ticket to its end. Each step is durable: a crash resumes
 * at the step it was in, and a person can take days to answer. The workflow
 * holds only the order of things; the steps do the work.
 */
export async function caseFlow(
  workspaceId: string,
  caseId: string,
): Promise<End> {
  "use workflow";
  let next: Next = { work: true };
  let failures = 0;
  while (true) {
    try {
      const after = await pass(workspaceId, caseId, next);
      if (typeof after === "string") return after;
      next = after;
      failures = 0;
    } catch {
      // A shop can be deleted under its run: then nothing is left to do. A
      // look that fails says nothing, so the run goes on.
      if (await goneStep(workspaceId, caseId).catch(() => false)) return "gone";
      // A step out of retries: a person gets the case, with the proposal in
      // play. If even that fails, wait a minute before each new try.
      if (++failures > 1) await sleep("1m");
      next = { broken: inPlay(next) };
    }
  }
}

function inPlay(next: Next): string | null {
  if ("proposalId" in next) return next.proposalId;
  if ("ask" in next) return next.ask.proposalId;
  if ("execute" in next) return next.execute;
  if ("broken" in next) return next.broken;
  return null;
}

async function pass(
  workspaceId: string,
  caseId: string,
  next: Next,
): Promise<Next | End> {
  if ("work" in next) return agentStep(workspaceId, caseId);
  if ("broken" in next)
    return { ask: await brokenStep(workspaceId, caseId, next.broken) };
  if ("ask" in next) return putToPerson(workspaceId, caseId, next.ask);
  if ("proposalId" in next) {
    const question = await gateStep(workspaceId, caseId, next.proposalId);
    return question
      ? { ask: question }
      : { execute: next.proposalId, askId: null };
  }
  return carryOut(workspaceId, caseId, next.execute, next.askId);
}

/** Opens the ask and waits for a person's answer. */
async function putToPerson(
  workspaceId: string,
  caseId: string,
  question: Question,
): Promise<Next | End> {
  // The run names the ask, so its wake is registered before anyone can see it.
  const askId = `ask_${crypto.randomUUID()}`;
  const answered = createHook<Record<string, never>>({
    token: `ask:${askId}`,
  });
  await answered.getConflict();
  await openAskStep(workspaceId, caseId, askId, question);
  await answered;
  answered.dispose();
  const decided = await decisionStep(workspaceId, askId);
  if (decided === "gone") return "gone";
  // Woken without an answer: the order changed under the question.
  if (!decided)
    return { ask: await askAgainStep(workspaceId, caseId, askId, question) };
  if (decided.choice === "take_over") return "taken_over";
  if (decided.choice === "decline") return { work: true };
  // Approved or changed: a person's word passes over the gate's rules.
  // The executor still refuses what cannot be done.
  return { execute: decided.proposalId as string, askId };
}

/**
 * Waits out the undo window, then carries the proposal out. What a person
 * approved stands. What the gate let through alone must pass it again right
 * before it goes out: a saved answer can be stopped during the wait, which is
 * five seconds, or days while an admin has stopped all runs.
 */
async function carryOut(
  workspaceId: string,
  caseId: string,
  proposalId: string,
  askId: string | null,
): Promise<Next | End> {
  // ponytail: the agent's own actions wait the five seconds too, though only
  // a person's approval can be undone; an admin can still stop all runs.
  const undo = createHook<Record<string, never>>({
    token: `undo:${askId ?? proposalId}`,
  });
  const undone = await Promise.race([
    sleep(UNDO).then(() => false),
    undo.then(() => true),
  ]);
  undo.dispose();
  // The wake is only quick news: the executor reads the undo from the record.
  let outcome: Awaited<ReturnType<typeof executeStep>> = "undone";
  while (!undone) {
    const question =
      askId === null
        ? await gateAgainStep(workspaceId, caseId, proposalId)
        : null;
    if (question) return { ask: question };
    // ponytail: an answer stopped between that look and the executor's claim is
    // still used once. It held a moment before, as for a case that closed just
    // then, and the case shows it. The gate inside the claim closes the gap.
    outcome = await executeStep(workspaceId, proposalId, askId);
    if (outcome !== "paused") break;
    // An admin stopped all runs: the case waits as it is until they resume.
    // The hook is registered before looking again, so a resume between the
    // two is not missed.
    const resumed = createHook<Record<string, never>>({
      token: `resume:${proposalId}`,
    });
    await resumed.getConflict();
    if (await stoppedStep(workspaceId)) await resumed;
    resumed.dispose();
  }
  if (outcome === "undone")
    return { ask: await aboutStep(workspaceId, proposalId, "undone") };
  if (outcome === "refused")
    return { ask: await aboutStep(workspaceId, proposalId, "unable") };
  return outcome === "done" ? "closed" : "in_doubt";
}

async function agentStep(workspaceId: string, caseId: string): Promise<Next> {
  "use step";
  const found = await withWorkspace(workspaceId, async (tx) => {
    const [c] = await tx
      .select({
        replay: cases.replay,
        createdAt: cases.createdAt,
        agentVersion: cases.agentVersion,
      })
      .from(cases)
      .where(eq(cases.id, caseId));
    const [{ turns }] = await tx
      .select({ turns: count() })
      .from(caseEvents)
      .where(
        and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "model_turn")),
      );
    return { ...c, turns };
  });
  let client: ModelClient;
  if (found.replay)
    client = replayClient(
      found.replay.turns.slice(found.turns) as Anthropic.Message[],
    );
  else if (process.env.ANTHROPIC_API_KEY) client = new Anthropic();
  else
    return {
      ask: {
        proposalId: null,
        rule: "model_unavailable",
        question: "No model is connected, so I can't work on this one.",
        found: [],
        wouldDo: "",
      },
    };
  const opts = {
    workspaceId,
    caseId,
    // The day the customer wrote, so a resumed run sends the same history.
    now: found.createdAt,
    client,
  };
  // A case the single agent started keeps it to its end: the crew cannot
  // carry on from its history.
  let run: { proposalId: string | null };
  try {
    run = found.agentVersion?.startsWith("solo-")
      ? await runCase({ ...opts, model: MODEL, effort: EFFORT })
      : await runCrew(opts);
  } catch (e) {
    // Not a fault to retry: there is nothing more to play, so a person has it.
    if (!found.replay || !(e instanceof RecordingOver)) throw e;
    return {
      ask: {
        proposalId: null,
        rule: "recording_over",
        question: "The recording ends here. What should happen?",
        found: [],
        wouldDo: "",
      },
    };
  }
  if (run.proposalId) return { proposalId: run.proposalId };
  const [c] = await withWorkspace(workspaceId, (tx) =>
    tx.select({ ask: cases.ask }).from(cases).where(eq(cases.id, caseId)),
  );
  const asked = c.ask as Ask;
  return {
    ask: {
      proposalId: null,
      rule: asked.reason,
      question: asked.question,
      found: asked.found,
      wouldDo: asked.wouldDo,
    },
  };
}

async function brokenStep(
  workspaceId: string,
  caseId: string,
  proposalId: string | null,
): Promise<Question> {
  "use step";
  return withWorkspace(workspaceId, async (tx) => {
    const notes = await tx
      .select({ data: caseEvents.data })
      .from(caseEvents)
      .where(
        and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "tool_result")),
      )
      .orderBy(caseEvents.seq);
    const [p] = proposalId
      ? await tx.select().from(proposals).where(eq(proposals.id, proposalId))
      : [];
    return {
      proposalId,
      rule: "broken",
      question: "I couldn't finish this one. What should happen?",
      found: notes.flatMap(({ data }) => noted(data as Note)),
      wouldDo: p ? inWords(p) : "",
    };
  });
}

async function gateStep(
  workspaceId: string,
  caseId: string,
  proposalId: string,
): Promise<Question | null> {
  "use step";
  return withWorkspace(workspaceId, (tx) => gated(tx, caseId, proposalId));
}

/** The gate once more, right before an action nobody approved goes out. */
async function gateAgainStep(
  workspaceId: string,
  caseId: string,
  proposalId: string,
): Promise<Question | null> {
  "use step";
  return withWorkspace(workspaceId, async (tx) => {
    // Already begun: the shop may have acted, so the executor must finish it,
    // even if runs were stopped or its answer was retired since.
    // ponytail: that also sends out one that was claimed but never reached the
    // shop. Asking the provider first would tell the two apart.
    const [begun] = await tx
      .select({ id: executions.id })
      .from(executions)
      .where(eq(executions.proposalId, proposalId));
    return begun ? null : gated(tx, caseId, proposalId);
  });
}

/** What to ask a person, or null when the gate lets it through. */
async function gated(
  tx: Tx,
  caseId: string,
  proposalId: string,
): Promise<Question | null> {
  const verdict = await gate(tx, caseId, proposalId, new Date());
  if (verdict.result === "act") {
    await recordUses(tx, caseId, proposalId, verdict.used ?? []);
    return null;
  }
  const [p] = await tx
    .select()
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return questionFor(p, verdict, []);
}

/** Rule 9 says itself what is open, and after it nothing is. */
const fromRule9 = new Set<string>([...kinds, "answer_misused", "declined"]);

/** The gate's verdict on a proposal as a question for a person. */
function questionFor(
  p: Proposal & { id: string },
  verdict: GateResult,
  found: string[],
): Question {
  const open = verdict.result === "ask" ? verdict.open : undefined;
  return {
    proposalId: p.id,
    rule: verdict.result === "act" ? "facts_changed" : verdict.rule,
    question:
      verdict.result === "refuse"
        ? "The shop would refuse this. What should happen?"
        : `${act(p)}?`,
    found:
      verdict.result === "act"
        ? found
        : [
            ...found,
            ...(verdict.result === "ask" ? (verdict.found ?? []) : []),
            ...(fromRule9.has(verdict.rule) ? [] : (open ?? [])).map(
              (q) => q.what,
            ),
            verdict.why,
          ],
    wouldDo: inWords(p),
    open,
  };
}

/** A question about a proposal that was stopped or could not be carried out. */
async function aboutStep(
  workspaceId: string,
  proposalId: string,
  rule: "undone" | "unable",
): Promise<Question> {
  "use step";
  const [p] = await withWorkspace(workspaceId, (tx) =>
    tx.select().from(proposals).where(eq(proposals.id, proposalId)),
  );
  return {
    proposalId,
    rule,
    question:
      rule === "undone"
        ? "You stopped this before it went out. What should happen instead?"
        : "This could not be carried out. What should happen?",
    found: [],
    wouldDo: inWords(p),
  };
}

async function openAskStep(
  workspaceId: string,
  caseId: string,
  askId: string,
  question: Question,
) {
  "use step";
  await withWorkspace(workspaceId, async (tx) => {
    let said = await warningOf(tx, caseId);
    // The ask that says it could not read the message needs no second word of it.
    if (said[0] === UNREAD && question.question === CANNOT_READ) said = [];
    // Every question about a flagged message says so first, whatever it asks.
    // No line is said twice.
    const found = [...new Set([...said, ...question.found])];
    await openAsk(tx, { id: askId, caseId, ...question, found });
  });
}

/** The crew's warning about the case's message, if it has one. */
async function warningOf(tx: Tx, caseId: string): Promise<string[]> {
  const said = warning(await crewSignals(tx, caseId));
  if (said.length) return said;
  // A run that broke before any outcome has no signals: ask Intake's own turn.
  const turns = await tx
    .select({ data: caseEvents.data })
    .from(caseEvents)
    .where(
      and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "model_turn")),
    )
    .orderBy(desc(caseEvents.seq));
  const read = turns
    .map((t) => t.data as CrewTurn)
    .find((turn) => turn.role === "intake");
  const form = read && parse(read.content, IntakeForm);
  if (!form?.value.steering.flagged) return [];
  return warning({ steering: form.value.steering.passage ?? "" });
}

/** The answer to an ask, null when it has none, "gone" with its shop. */
async function decisionStep(workspaceId: string, askId: string) {
  "use step";
  const [found] = await withWorkspace(workspaceId, (tx) =>
    tx
      .select({ choice: decisions.choice, proposalId: decisions.proposalId })
      .from(asks)
      .leftJoin(
        decisions,
        and(
          eq(decisions.workspaceId, asks.workspaceId),
          eq(decisions.askId, asks.id),
        ),
      )
      .where(eq(asks.id, askId)),
  );
  if (!found) return "gone";
  return found.choice ? found : null;
}

async function goneStep(workspaceId: string, caseId: string) {
  "use step";
  const found = await withWorkspace(workspaceId, (tx) =>
    tx.select({ id: cases.id }).from(cases).where(eq(cases.id, caseId)),
  );
  return found.length === 0;
}

/**
 * The order changed under the question: put it again, with what changed and
 * the gate's fresh look. A person was asked, so it never acts on its own now.
 */
async function askAgainStep(
  workspaceId: string,
  caseId: string,
  askId: string,
  question: Question,
): Promise<Question> {
  "use step";
  const { proposalId } = question;
  if (!proposalId) return question;
  return withWorkspace(workspaceId, async (tx) => {
    const [p] = await tx
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    const [{ facts }] = await tx
      .select({ facts: asks.facts })
      .from(asks)
      .where(eq(asks.id, askId));
    const changes = await changedSince(tx, facts, p.orderNumber);
    const verdict = await gate(tx, caseId, proposalId, new Date(), "waiting");
    return questionFor(p, verdict, [
      "The order changed while this waited:",
      ...changes,
    ]);
  });
}

async function executeStep(
  workspaceId: string,
  proposalId: string,
  askId: string | null,
) {
  "use step";
  const outcome = await execute(workspaceId, proposalId, undefined, askId);
  const [c] = await withWorkspace(workspaceId, (tx) =>
    tx
      .select({ replay: cases.replay })
      .from(proposals)
      .innerJoin(cases, eq(cases.id, proposals.caseId))
      .where(eq(proposals.id, proposalId)),
  );
  // A recording can ask for the worst moment to lose the connection: after
  // the shop acted, before anyone heard. The retry must not act again.
  if (c.replay?.flaky && getStepMetadata().attempt === 1)
    throw new Error("The connection dropped after the shop acted.");
  return outcome;
}

async function stoppedStep(workspaceId: string) {
  "use step";
  return withWorkspace(workspaceId, stopped);
}

const dollars = (cents: number | null) => `$${((cents ?? 0) / 100).toFixed(2)}`;
/** What a proposal would do to the order, like "Refund $84.00 on order 10482". */
function act(p: Proposal): string {
  const order = `order ${p.orderNumber}`;
  return {
    refund: `Refund ${dollars(p.amountCents)} on ${order}`,
    store_credit: `Give ${dollars(p.amountCents)} in store credit`,
    replacement: `Send a replacement for ${order}`,
    return_label: `Send a return label for ${order}`,
    cancel_order: `Cancel ${order} and refund ${dollars(p.amountCents)}`,
    reply_only: "Reply without changing anything",
  }[p.action];
}

/** What a proposal would do, for the person deciding. */
const inWords = (p: Proposal) => `${act(p)}, and reply: "${p.reply}"`;
