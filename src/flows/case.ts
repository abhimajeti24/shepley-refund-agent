import type Anthropic from "@anthropic-ai/sdk";
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  sql,
} from "drizzle-orm";
import { createHook, getStepMetadata, RetryableError, sleep } from "workflow";
import { wasUndone } from "@/agent/cases";
import { inOurWords, mayPass, NoAllowance } from "@/agent/metered";
import { RecordingOver, replayClient, runCase } from "@/agent/run";
import type { Ask } from "@/agent/tools";
import { heldBack, modelFor, type NoModel } from "@/agent/who";
import {
  changedSince,
  type Facts,
  factsAllowed,
  factsOf,
  moreRefunded,
  openAsk,
  ordersUnknown,
} from "@/asks/asks";
import { byHand } from "@/asks/by-hand";
import { type MailKind, mailAsk, wanting } from "@/asks/mail";
import { ordersToChoose } from "@/asks/queries";
import {
  doubt,
  inDoubt,
  inWords,
  orderChanged,
  type Question,
  questionFor,
} from "@/asks/question";
import { type CrewTurn, parse } from "@/crew/call";
import { IntakeForm } from "@/crew/forms";
import { type Compared, type Note, noted } from "@/crew/noted";
import { CANNOT_READ, crewSignals, runCrew } from "@/crew/run";
import { type Tx, withWorkspace } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  proposals,
  shopActions,
  shopOrders,
} from "@/db/schema";
import { gate, movesMoney, UNREAD, warning } from "@/gate/gate";
import { moneyInText } from "@/lib/format";
import { logError, logKind } from "@/lib/log";
import { recordUses } from "@/memory/answers";
import { type CaseState, countedOnce } from "@/shop/actions";
import { doneByHand } from "@/shop/by-hand";
import { oneLine } from "@/shop/clause";
import { execute } from "@/shop/executor";
import {
  close,
  isShown,
  type Seen,
  type Sent,
  seenNow,
  sentElsewhere,
  sentOf,
  unsettled,
} from "@/shop/sent";
import { stopped } from "@/shop/stop";
import { currencyIn, type Store, storeOf } from "@/shop/store";
import { tryCopy } from "@/shopify/copy";
import { cannotSee, orderBehind, unseen } from "@/shopify/seen";
import { beforeCrew, beforeSending } from "./before-crew";

// What the single agent runs on, for the cases it started.
const MODEL = "claude-opus-5-5";
const EFFORT = "medium";
/** How long a person has to stop an action before it goes out. */
const UNDO = "5s";
/** How long a case waits before people are told by mail, and then once more. */
const MAILS = [
  ["5m", "first"],
  ["24h", "reminder"],
] as const;
/** How often a case may be held at its action before a person has it. */
const MOST_HELD = 10;
/** How often a step that asks a store is tried again when that is away. */
const TRIES_AGAIN = 3;

/** What the run does next. */
type Next =
  | { work: true }
  | { proposalId: string }
  | { ask: Question }
  | Allowed
  | { broken: string | null };
/** What may go out, and what allowed it: a person's answer, or the gate alone. */
type Allowed =
  | { execute: string; askId: string }
  /** With the order as it was then. A person's decision keeps its own. */
  | { execute: string; askId: null; facts: Facts | null };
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
  const held = { times: 0 };
  // What was last allowed. It knows what the order was like then, however often
  // what comes after it breaks.
  let allowed: Allowed | null = null;
  let failures = 0;
  while (true) {
    const broke = "broken" in next;
    if ("execute" in next) allowed = next;
    try {
      const after = await pass(workspaceId, caseId, next, held, allowed);
      if (typeof after === "string") return after;
      next = after;
      // Knowing what to ask is not yet asking it: that can still fail.
      if (!broke) failures = 0;
    } catch {
      // A shop can be deleted under its run, and so can what the customer
      // wrote: then nothing is left to do. A look that fails says nothing, so
      // the run goes on.
      if (await goneStep(workspaceId, caseId).catch(() => false)) return "gone";
      // A step out of retries: a person gets the case, with the proposal in
      // play. If even that fails, wait before each new try, a minute longer
      // each time, without an end: every try costs events at the host. A case
      // that can never be put to a person tries about 290 times in its first
      // month, where an hour at most would be 24 a day for ever. After an
      // outage of six hours the wait is still under half an hour.
      if (++failures > 1) await sleep(`${failures - 1}m`);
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
  held: { times: number },
  allowed: Allowed | null,
): Promise<Next | End> {
  if ("work" in next) return agentStep(workspaceId, caseId);
  if ("broken" in next)
    return {
      ask: await brokenStep(workspaceId, caseId, next.broken, allowed),
    };
  if ("ask" in next) return putToPerson(workspaceId, caseId, next.ask);
  if ("proposalId" in next)
    return gateStep(workspaceId, caseId, next.proposalId);
  return carryOut(workspaceId, caseId, next, held);
}

/** Opens the ask and waits for a person's answer, telling them by mail that it waits. */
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
  const put = await openAskStep(workspaceId, caseId, askId, question);
  if (typeof put === "string") {
    answered.dispose();
    return put;
  }
  const { mail } = put;
  // Made once and raced each time: an answer that comes while a mail is being
  // sent would go to the wait of the race before, and be lost.
  const answer = answered.then(() => true as const);
  if (mail)
    for (const [wait, kind] of MAILS) {
      if (await Promise.race([answer, sleep(wait).then(() => false as const)]))
        break;
      // Only news: the case waits all the same when it cannot be sent.
      await mailAskStep(workspaceId, askId, kind).catch(() => {});
    }
  await answer;
  answered.dispose();
  const decided = await decisionStep(workspaceId, askId);
  if (decided === "gone") return "gone";
  // Woken without an answer: the order changed under the question.
  if (!decided)
    return { ask: await askAgainStep(workspaceId, caseId, askId, question) };
  if (decided.choice === "take_over") return "taken_over";
  if (decided.choice === "went_out") return "closed";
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
  allowed: Allowed,
  held: { times: number },
): Promise<Next | End> {
  const { execute: proposalId, askId } = allowed;
  const facts = allowed.askId === null ? allowed.facts : null;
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
  let outcome: Exclude<Awaited<ReturnType<typeof execute>>, object> = "undone";
  while (!undone) {
    const question =
      askId === null
        ? await gateAgainStep(workspaceId, caseId, proposalId)
        : null;
    if (question) return { ask: question };
    // ponytail: an answer stopped between that look and the executor's claim is
    // still used once. It held a moment before, as for a case that closed just
    // then, and the case shows it. The gate inside the claim closes the gap.
    const sent = await executeStep(workspaceId, proposalId, askId, facts);
    if (typeof sent === "object") return sent;
    outcome = sent;
    if (outcome !== "paused") break;
    // Stopped again at every resume, it would go round for ever at the host's
    // cost, and nothing would ever go out.
    if (++held.times > MOST_HELD)
      return handOverStep(workspaceId, caseId, proposalId);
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
    return {
      ask: await aboutStep(workspaceId, proposalId, "undone", askId, facts),
    };
  // Nobody has to wake the run when the stop ends: a person answers when they
  // like, and until then an approval is refused.
  if (outcome === "stopped") {
    const rule = "site_stopped";
    return {
      ask: await aboutStep(workspaceId, proposalId, rule, askId, facts),
    };
  }
  if (outcome === "changed")
    return {
      ask: await changedStep(workspaceId, caseId, proposalId, askId, facts),
    };
  if (outcome === "refused")
    return { ask: await aboutStep(workspaceId, proposalId, "unable", askId) };
  return outcome === "done" ? "closed" : "in_doubt";
}

async function agentStep(workspaceId: string, caseId: string): Promise<Next> {
  "use step";
  // Before a model is even looked for, on every way that leads to one.
  const lastTry = getStepMetadata().attempt > TRIES_AGAIN;
  const question = await beforeCrew(workspaceId, caseId, lastTry);
  if (question) return { ask: question };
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
  const client = found.replay
    ? replayClient(found.replay.turns.slice(found.turns) as Anthropic.Message[])
    : await modelFor(workspaceId);
  if ("rule" in client) return noModel(workspaceId, caseId, client);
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
      : await runCrew({
          ...opts,
          sinceAsked: (draft) => sinceAsked(workspaceId, draft),
        });
  } catch (e) {
    // Not a fault to retry, or the case would run against the limit again and
    // again. A person has it, and only their no brings it back.
    if (e instanceof NoAllowance)
      return noModel(workspaceId, caseId, heldBack[e.why]);
    // The library does not wait and try again, so the step does. The run stores
    // what is thrown here, so it holds nothing. Why is in the log, and of an
    // answer only its status.
    if (mayPass(e)) {
      logKind("asking a model", Object(e).status ?? e);
      const away = "The model could not be asked now";
      throw lastTry
        ? new Error(away)
        : new RetryableError(away, { retryAfter: "30s" });
    }
    const failed = inOurWords(e);
    if (failed) {
      logKind("asking a model", Object(e).status ?? failed);
      throw failed;
    }
    // Trying again gives nothing here: the recording is over, so a person has it.
    if (!found.replay || !(e instanceof RecordingOver)) throw e;
    return {
      ask: {
        proposalId: null,
        rule: "recording_over",
        question: "The recording ends here, so a person finishes this one.",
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
agentStep.maxRetries = TRIES_AGAIN;

/** No model works on it, or none goes on: a person has it, with what was found. */
const noModel = async (
  workspaceId: string,
  caseId: string,
  why: NoModel,
): Promise<Next> => ({
  ask: {
    ...why,
    proposalId: null,
    found: await withWorkspace(workspaceId, (tx) => foundSoFar(tx, caseId)),
    wouldDo: "",
  },
});

/** What the crew found on a case, also in a round that has not ended. */
async function foundSoFar(tx: Tx, caseId: string): Promise<string[]> {
  const notes = await tx
    .select({ data: caseEvents.data })
    .from(caseEvents)
    .where(
      and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "tool_result")),
    )
    .orderBy(caseEvents.seq);
  return notes.flatMap(({ data }) => noted(data as Note));
}

/**
 * The new ask keeps the order as it is now, so what changed since a person was
 * last asked about this proposal is said here or never. Where nobody was, it
 * counts from when the proposal was allowed. If the shop had already acted, the
 * change is this very action, and a person must see it before they approve it
 * again. What was sent in a store is not asked about here: `openAskStep` puts that
 * first. What staff did there is told as their word.
 */
async function brokenStep(
  workspaceId: string,
  caseId: string,
  proposalId: string | null,
  allowed: Allowed | null,
): Promise<Question> {
  "use step";
  return withWorkspace(workspaceId, async (tx) => {
    const notes = await foundSoFar(tx, caseId);
    const [p] = proposalId
      ? await tx.select().from(proposals).where(eq(proposals.id, proposalId))
      : [];
    let changes: string[] = [];
    const store = await storeOf(tx);
    const askId = allowed?.execute === p?.id ? allowed?.askId : null;
    const byStaff =
      store &&
      p &&
      doneByHand(p.action) &&
      askId &&
      !(await wasUndone(tx, caseId, askId));
    if (p) {
      const [asked] = await tx
        .select({ facts: asks.facts })
        .from(asks)
        .where(and(eq(asks.caseId, caseId), eq(asks.proposalId, p.id)))
        .orderBy(desc(asks.createdAt))
        .limit(1);
      let seen: unknown = asked?.facts;
      if (!asked && allowed?.execute === p.id) {
        const { askId } = allowed;
        const facts = askId === null ? allowed.facts : null;
        seen = await factsAllowed(tx, caseId, askId, facts);
      }
      changes = await changedSince(tx, caseId, seen, p.orderNumber);
    }
    return {
      proposalId,
      rule: "broken",
      question: "I couldn't finish this one. What should happen?",
      found: [
        ...(byStaff ? [SAID_DONE] : []),
        ...(changes.length ? [orderChanged, ...changes] : []),
        ...notes,
      ],
      wouldDo: p ? inWords(p, store) : "",
    };
  });
}

async function gateStep(
  workspaceId: string,
  caseId: string,
  proposalId: string,
): Promise<{ ask: Question } | Allowed> {
  "use step";
  return withWorkspace(workspaceId, async (tx) => {
    const question = await gated(tx, caseId, proposalId);
    if (question) return { ask: question };
    // The gate has locked the order, so these are the facts it judged.
    const [p] = await tx
      .select({ action: proposals.action, orderNumber: proposals.orderNumber })
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    const facts =
      p.action === "reply_only" || p.orderNumber === null
        ? null
        : await factsOf(tx, caseId, p.orderNumber);
    return { execute: proposalId, askId: null, facts };
  });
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
  return questionFor(p, verdict, [], await storeOf(tx));
}

/**
 * A question about a proposal that was stopped or could not be carried out.
 * The new ask keeps the order as it is now, so what changed before an undo is
 * said here or never. What the shop refused has not changed: `execute` says
 * that first.
 */
async function aboutStep(
  workspaceId: string,
  proposalId: string,
  rule: "undone" | "unable" | "site_stopped",
  askId: string | null = null,
  facts: Facts | null = null,
): Promise<Question> {
  "use step";
  return about(workspaceId, proposalId, rule, askId, facts);
}

const SAID_DONE =
  "Staff said that this is done in Shopify. The case was not closed with it.";
/** What is asked instead about something that staff did in Shopify themselves. */
const TAKEN_BACK = {
  rule: "taken_back",
  question:
    "You stopped this before the case closed. Take it back in Shopify too. What should happen instead?",
};
const NOT_CLOSED = {
  rule: "not_closed",
  question:
    "I couldn't close this case with what was done in Shopify, as something else on it may have gone out. What should happen?",
};

async function about(
  workspaceId: string,
  proposalId: string,
  rule: "undone" | "unable" | "site_stopped",
  askId: string | null,
  facts: Facts | null,
  /** Why it could not be carried out, where the store said so. */
  why?: string,
): Promise<Question> {
  const found = await withWorkspace(workspaceId, async (tx) => {
    const store = await storeOf(tx);
    const [p] = await tx
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    if (rule === "unable") {
      // What the gate let through alone may have come past the shop's volume
      // since. Then the gate says so, and in its own words.
      const verdict = askId
        ? null
        : await gate(tx, p.caseId, proposalId, new Date());
      const held =
        verdict?.result === "ask" ? questionFor(p, verdict, [], store) : null;
      return { p, store, changes: [], held };
    }
    const seen = await factsAllowed(tx, p.caseId, askId, facts);
    const changes = await changedSince(tx, p.caseId, seen, p.orderNumber);
    return { p, store, changes, held: null };
  });
  const { p, store, changes, held } = found;
  if (held) return held;
  // By then staff did it, so nothing here says that it did not happen.
  const byStaff =
    store && doneByHand(p.action)
      ? { undone: TAKEN_BACK, unable: NOT_CLOSED, site_stopped: null }[rule]
      : null;
  return {
    proposalId,
    ...(byStaff ?? {
      rule,
      question: {
        undone:
          "You stopped this before it went out. What should happen instead?",
        unable: "This could not be carried out. What should happen?",
        site_stopped:
          "Shepley was stopped for all shops before this went out. Nothing went out.",
      }[rule],
    }),
    found: why ? [why] : changes.length ? [orderChanged, ...changes] : [],
    wouldDo: inWords(p, store),
  };
}

/**
 * What a store's staff did to this draft's order since the case last asked about
 * it. The crew can go on from what it had found before that. A draft that names
 * no order rests on the one it is about, and where that is no longer clear, on
 * the one that the last question rested on.
 */
async function sinceLastAsk(
  tx: Tx,
  caseId: string,
  proposalId: string,
): Promise<{ changes: string[]; restsOn: number | null }> {
  const [p] = await tx
    .select({ orderNumber: proposals.orderNumber })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  const behind = await orderBehind(tx, caseId, proposalId);
  const number = p?.orderNumber ?? behind;
  const about = sql<number>`coalesce(${proposals.orderNumber}, (${asks.facts}->>'orderNumber')::int)`;
  const [last] = await tx
    .select({ facts: asks.facts, number: about })
    .from(asks)
    .leftJoin(proposals, eq(proposals.id, asks.proposalId))
    .where(
      and(
        eq(asks.caseId, caseId),
        isNotNull(asks.facts),
        number === null ? undefined : eq(about, number),
      ),
    )
    .orderBy(desc(asks.createdAt))
    .limit(1);
  if (!last) return { changes: [], restsOn: behind };
  return {
    changes: await changedSince(tx, caseId, last.facts, last.number),
    restsOn: number === null ? last.number : behind,
  };
}

/**
 * What changed on the order of a draft of the crew since a person was first asked
 * about it, for the crew to hear with their no. The same draft can have been put
 * to them again since, and that question holds the order as it was by then. Null
 * when there is no draft or no order was known, undefined in a sample shop.
 */
async function sinceAsked(
  workspaceId: string,
  proposalId: string | null,
): Promise<Compared | null | undefined> {
  return withWorkspace(workspaceId, async (tx) => {
    if (!(await storeOf(tx))) return undefined;
    if (!proposalId) return null;
    const [first] = await tx
      .select({
        caseId: asks.caseId,
        facts: asks.facts,
        number: proposals.orderNumber,
      })
      .from(asks)
      .innerJoin(proposals, eq(proposals.id, asks.proposalId))
      .where(and(eq(asks.proposalId, proposalId), isNotNull(asks.facts)))
      .orderBy(asks.createdAt)
      .limit(1);
    if (!first) return null;
    const { caseId, facts, number } = first;
    const orderNumber = number ?? (facts as Facts).orderNumber;
    if (orderNumber === undefined) return null;
    const changes = await changedSince(tx, caseId, facts, number);
    // Shopify names the products, and a name with a line of its own could pass
    // for another change.
    return { orderNumber, lines: changes.map(oneLine) };
  });
}

type Look = { seen: Seen; at: Date; copied: boolean };
/** What Shopify shows of something that was sent, and of its order. */
async function lookAgain(workspaceId: string, sent: Sent): Promise<Look> {
  const seen = await seenNow(workspaceId, sent);
  const at = new Date();
  const copied =
    seen !== "away" &&
    seen !== "gone" &&
    (await tryCopy(workspaceId, sent.p.caseId)) === "copied";
  return { seen, at, copied };
}

/**
 * Whatever is to be asked about a case of a store: what was sent for it comes
 * first. "closed" when that went out, and nobody is asked, "taken_over" when a
 * person said that it did not. While nobody knows, only that is asked. What was
 * sent, when Shopify has to be looked at before.
 */
async function sentFirst(
  tx: Tx,
  caseId: string,
  question: Question,
  look: Look | null,
): Promise<Question | Sent | "closed" | "taken_over"> {
  // The case first, as everywhere, so that nothing is sent meanwhile.
  await tx
    .select({ id: cases.id })
    .from(cases)
    .where(eq(cases.id, caseId))
    .for("update");
  const sent = await sentOf(tx, caseId);
  if (!sent) return question;
  if (!unsettled(sent)) return sent.state === "done" ? "closed" : "taken_over";
  if (!look) return sent;
  const { id, orderId } = sent;
  if (orderId && (sent.written || isShown(look.seen))) {
    const refunded = typeof look.seen === "object" ? look.seen : null;
    await close(tx, { ...sent, orderId }, refunded);
    return "closed";
  }
  await tx
    .update(executions)
    .set({ state: "in_doubt", updatedAt: sql`now()` })
    .where(eq(executions.id, id));
  const [order] = look.copied
    ? await tx
        .select({ refundedCents: shopOrders.refundedCents })
        .from(shopOrders)
        .where(eq(shopOrders.id, orderId ?? ""))
    : [];
  const why = question.rule === "in_doubt" ? question.found : [];
  const refundedCents = order?.refundedCents ?? null;
  return inDoubt(sent, why, { ...look, refundedCents }, await storeOf(tx));
}

/** Behind the change that is told, where that is all that came after it. */
const CAME_AFTER = "That refund came after the customer wrote.";
/**
 * The question's lines, and with them what of an order was refunded, for the
 * person who is asked about giving more: the crew can have read it before that,
 * and then nothing else says so. What came after the message stands apart, as it
 * can be what the customer asked for. Only money whose row has a time is given
 * one: a refund that is still under way at Shopify is in its total, but has no
 * row. The amounts come to that total, with what a change that is told covers, but
 * not where a person saw a refund that Shopify does not show. That one is told by
 * its row and taken off the total all the same. So the lines can say more than
 * the total, and as much of other money without a row can go untold.
 * Without a draft, or with a reply that they wrote themselves, it is about every
 * order that the person can choose. The form there shows what was refunded, but
 * not that it came after the message. So what came before is left to the form.
 */
async function withRefunds(
  tx: Tx,
  caseId: string,
  /** The number of the draft's order, or the ids of all there are to choose. */
  about: number | string[],
  /** The order that a change is about where its line names none, if that is known. */
  compared: number | null,
  store: Store,
  found: string[],
): Promise<string[]> {
  const drafted = typeof about === "number";
  const cents = (later: boolean) =>
    sql`coalesce(sum(${shopActions.amountCents}) filter (where (${shopActions.createdAt} > ${cases.createdAt}) = ${later}), 0)`.mapWith(
      Number,
    );
  const orders = await tx
    .select({
      number: shopOrders.number,
      cents: shopOrders.refundedCents,
      after: cents(true),
      before: cents(false),
    })
    .from(shopOrders)
    .innerJoin(cases, eq(cases.id, caseId))
    .leftJoin(
      shopActions,
      and(
        eq(shopActions.orderId, shopOrders.id),
        eq(shopActions.kind, "refund"),
        countedOnce,
      ),
    )
    .where(
      drafted ? eq(shopOrders.number, about) : inArray(shopOrders.id, about),
    )
    .groupBy(shopOrders.workspaceId, shopOrders.id)
    .orderBy(shopOrders.number);
  const text = (cents: number) => moneyInText(cents, currencyIn(store));
  let lines = found;
  for (const { number, cents, after, before } of orders) {
    const rest = Math.max(0, cents - after - before);
    /** The line that tells of a change by so much, if there is one. */
    const told = (cents: number) => {
      const change = moreRefunded(text(cents));
      // Otherwise a line that names no order can be about any of them.
      return found.find(
        (l) =>
          (number === compared && l === change) ||
          l === `order ${number}: ${change}`,
      );
    };
    const all = told(cents);
    const that = after > 0 ? told(after) : undefined;
    // The same change is not taken for two refunds.
    const covered =
      all ?? (that ? undefined : (told(rest) ?? told(after + rest)));
    if (that) {
      // Said of one order already, it would not be clear beside another.
      const cameAfter = lines.includes(CAME_AFTER)
        ? `That refund of order ${number} came after the customer wrote.`
        : CAME_AFTER;
      lines = lines.flatMap((l) => (l === that ? [l, cameAfter] : [l]));
    }
    const more = [
      ...(after > 0 && !that
        ? [
            `${text(after)} of order ${number} was refunded after the customer wrote.`,
          ]
        : []),
      ...(drafted && before > 0 && !all
        ? [`${text(before)} of order ${number} was refunded before.`]
        : []),
    ];
    if (rest > 0 && !covered)
      more.push(
        `${after || (drafted && before) ? "Another " : ""}${text(rest)} of order ${number} was refunded.`,
      );
    // What the crew found can hold the very same words.
    lines = [...lines, ...more.filter((l) => drafted || !lines.includes(l))];
  }
  return lines;
}

/** The orders that whoever fills in the whole form can finish the case on. */
async function toChoose(tx: Tx, caseId: string): Promise<string[]> {
  const [c] = await tx.select().from(cases).where(eq(cases.id, caseId));
  if (!c?.customerId) return [];
  const text = `${c.subject} ${c.message}`;
  const orders = await ordersToChoose(tx, c.customerId, text, null);
  return orders.filter((o) => !o.hidden).map((o) => o.id);
}

/**
 * Puts the ask, and says whether anyone wants a mail about it. In a store it can
 * find that nothing is left to ask: then it says how the case ended.
 */
async function openAskStep(
  workspaceId: string,
  caseId: string,
  askId: string,
  given: Question,
): Promise<{ mail: boolean } | "closed" | "taken_over"> {
  "use step";
  const put = (look: Look | null) =>
    withWorkspace(workspaceId, async (tx) => {
      const question = await sentFirst(tx, caseId, given, look);
      if (typeof question === "string" || "sentAt" in question) return question;
      let said = await warningOf(tx, caseId);
      // The ask that says it could not read the message needs no second word of it.
      if (said[0] === UNREAD && question.question === CANNOT_READ) said = [];
      let restsOn: number | null = null;
      let gives: number | string[] | null = null;
      let compared: number | null = null;
      const store = await storeOf(tx);
      if (store) {
        // What Shopify shows is not known while it cannot be asked.
        const missing = (await ordersUnknown(tx, caseId, question.rule))
          ? []
          : await unseen(tx, caseId);
        if (missing.length && question.question !== cannotSee(missing))
          said.push(cannotSee(missing));
        // What was sent did not wait, and the change can be this very action. That
        // question says itself what Shopify shows.
        if (question.proposalId && question.rule !== "in_doubt") {
          const since = await sinceLastAsk(tx, caseId, question.proposalId);
          if (since.changes.length) said.push(orderChanged, ...since.changes);
          restsOn = since.restsOn;
          const [p] = await tx
            .select({
              action: proposals.action,
              number: proposals.orderNumber,
              author: proposals.author,
              caseId: proposals.caseId,
              /** The same number, where that order is the case's customer's. */
              own: shopOrders.number,
            })
            .from(proposals)
            .innerJoin(cases, eq(cases.id, proposals.caseId))
            .leftJoin(
              shopOrders,
              and(
                eq(shopOrders.number, proposals.orderNumber),
                eq(shopOrders.customerId, cases.customerId),
              ),
            )
            .where(eq(proposals.id, question.proposalId));
          // One that is still open can be settled before this is read, so only
          // the page says that.
          if (p?.number && p.action !== "reply_only")
            for (const other of await sentElsewhere(tx, caseId, [p.number]))
              if (!other.open) said.push(other.says);
          // Also while the case has no customer: once Shopify knows them again,
          // a yes to this very question can still send it.
          if (p && movesMoney(p.action)) gives = p.number;
          // A reply gives nothing itself. But a person can change one that names
          // its order to store credit or a cancellation of that, and one that they
          // wrote themselves to anything, on any order there is to choose. It can
          // also name the order of someone else, and of that nothing is told.
          if (p?.action === "reply_only")
            gives =
              p.number === null && (await byHand(tx, p))
                ? await toChoose(tx, caseId)
                : p.own;
          compared = p?.number ?? restsOn;
        }
        if (!question.proposalId) gives = await toChoose(tx, caseId);
      }
      // Every question about a flagged message says so first, whatever it asks.
      // No line is said twice.
      let found = [...new Set([...said, ...question.found])];
      if (store && gives !== null)
        found = await withRefunds(tx, caseId, gives, compared, store, found);
      await openAsk(tx, { id: askId, caseId, ...question, found, restsOn });
      return null;
    });
  let ended = await put(null);
  if (ended && typeof ended === "object")
    ended = await put(await lookAgain(workspaceId, ended));
  if (typeof ended === "string") return ended;
  // The ask is there, so not knowing this must not break the case. The step
  // that mails looks for itself. Asked once: whoever turns the mails on later is
  // mailed about the next question, not about this one.
  const people = await wanting(workspaceId).catch((e) =>
    logError("who wants ask mail", e),
  );
  return { mail: people?.length !== 0 };
}

/**
 * ponytail: a shop's people are mailed one after another, 10 seconds each at
 * most, and the host stops a step after 300. Should all of them hang, that is
 * enough for about 25 people. The way out for a larger shop: a step for each.
 */
async function mailAskStep(workspaceId: string, askId: string, kind: MailKind) {
  "use step";
  try {
    await mailAsk(workspaceId, askId, kind, new Date());
  } catch (e) {
    logError("ask mail", e);
    throw e;
  }
}
mailAskStep.maxRetries = 3;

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

/** Whether nothing can be done on it any more: its shop is gone, or its words are. */
async function goneStep(workspaceId: string, caseId: string) {
  "use step";
  const found = await withWorkspace(workspaceId, (tx) =>
    tx
      .select({ id: cases.id })
      .from(cases)
      .where(and(eq(cases.id, caseId), isNull(cases.blankedAt))),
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
    const [{ facts }] = await tx
      .select({ facts: asks.facts })
      .from(asks)
      .where(eq(asks.id, askId));
    return changedQuestion(tx, caseId, proposalId, facts, "waiting");
  });
}

/** The same for an action the executor held back, since what allowed it no longer holds. */
async function changedStep(
  workspaceId: string,
  caseId: string,
  proposalId: string,
  askId: string | null,
  facts: Facts | null,
): Promise<Question> {
  "use step";
  return withWorkspace(workspaceId, async (tx) => {
    const seen = await factsAllowed(tx, caseId, askId, facts);
    return changedQuestion(tx, caseId, proposalId, seen, "working");
  });
}

async function changedQuestion(
  tx: Tx,
  caseId: string,
  proposalId: string,
  facts: unknown,
  state: CaseState,
): Promise<Question> {
  const [p] = await tx
    .select()
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  const changes = await changedSince(tx, caseId, facts, p.orderNumber);
  const verdict = await gate(tx, caseId, proposalId, new Date(), state);
  // What a person chose alone cites no clause, so the gate always asks about it.
  // Its reasons are meant for a draft. Here the change is the reason.
  const own = verdict.result === "ask" && (await byHand(tx, p));
  const question = questionFor(
    p,
    own ? { result: "act" } : verdict,
    [orderChanged, ...changes],
    await storeOf(tx),
  );
  // What the policy leaves open is kept all the same: a no here must hold for it.
  return own ? { ...question, open: verdict.open } : question;
}

/**
 * Carries it out, or gives what to ask a person: when its order cannot be
 * checked, or when Shopify said why not. Should the step die right after that,
 * the next try has only the general words.
 */
async function executeStep(
  workspaceId: string,
  proposalId: string,
  askId: string | null,
  facts: Facts | null,
) {
  "use step";
  const lastTry = getStepMetadata().attempt > TRIES_AGAIN;
  if (askId) {
    const ask = await beforeSending(workspaceId, proposalId, askId, lastTry);
    if (ask) return ask === "stopped" ? ask : { ask };
  }
  const outcome = await execute(
    workspaceId,
    proposalId,
    undefined,
    askId,
    facts,
    lastTry,
  );
  const [c] = await withWorkspace(workspaceId, (tx) =>
    tx
      .select({ replay: cases.replay, sentAt: executions.sentAt })
      .from(proposals)
      .innerJoin(cases, eq(cases.id, proposals.caseId))
      .leftJoin(executions, eq(executions.proposalId, proposals.id))
      .where(eq(proposals.id, proposalId)),
  );
  // A recording can ask for the worst moment to lose the connection: after
  // the shop acted, before anyone heard. The retry must not act again.
  if (c.replay?.flaky && getStepMetadata().attempt === 1)
    throw new Error("The connection dropped after the shop acted.");
  if (outcome === "in_doubt" && c.sentAt) return { ask: doubt(proposalId) };
  if (typeof outcome === "string") return outcome;
  if ("in_doubt" in outcome)
    return { ask: doubt(proposalId, outcome.in_doubt) };
  const { refused } = outcome;
  return {
    ask: await about(workspaceId, proposalId, "unable", askId, facts, refused),
  };
}
executeStep.maxRetries = TRIES_AGAIN;

/** A person has the case from here, as when they take it over themselves. */
export async function handOverStep(
  workspaceId: string,
  caseId: string,
  proposalId: string,
): Promise<Next | End> {
  "use step";
  return withWorkspace(workspaceId, async (tx) => {
    // The case first, as everywhere.
    await tx
      .select({ id: cases.id })
      .from(cases)
      .where(eq(cases.id, caseId))
      .for("update");
    // The step that asks says what became of it, or asks a person.
    if (await sentOf(tx, caseId)) return { ask: doubt(proposalId) };
    // Begun before it was held: the shop may have acted, so they must look.
    // One that did not go out, and was approved again, has not begun.
    const [begun] = await tx
      .select({ id: executions.id, state: executions.state })
      .from(executions)
      .where(
        and(
          eq(executions.proposalId, proposalId),
          notInArray(executions.state, ["refused", "undone"]),
        ),
      );
    // In a store, one that is only claimed sent nothing.
    const unsent = begun?.state === "pending" && (await storeOf(tx)) !== null;
    const state = begun && !unsent ? "in_doubt" : "taken_over";
    if (begun)
      await tx
        .update(executions)
        .set({ state: unsent ? "refused" : "in_doubt", updatedAt: new Date() })
        .where(
          and(eq(executions.id, begun.id), eq(executions.state, "pending")),
        );
    await tx.update(cases).set({ state }).where(eq(cases.id, caseId));
    return state;
  });
}

async function stoppedStep(workspaceId: string) {
  "use step";
  return withWorkspace(workspaceId, stopped);
}
