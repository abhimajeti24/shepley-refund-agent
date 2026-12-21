import Anthropic from "@anthropic-ai/sdk";
import { and, count, eq } from "drizzle-orm";
import { createHook, getStepMetadata, sleep } from "workflow";
import { type ModelClient, replayClient, runCase } from "@/agent/run";
import type { Ask } from "@/agent/tools";
import { openAsk } from "@/asks/asks";
import { withWorkspace } from "@/db/client";
import { caseEvents, cases, decisions, proposals } from "@/db/schema";
import { gate } from "@/gate/gate";
import type { Proposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { stopped } from "@/shop/stop";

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
};
type Next = { proposalId: string } | { ask: Question };

/**
 * One case from its ticket to its end. Each step is durable: a crash resumes
 * at the step it was in, and a person can take days to answer. The workflow
 * holds only the order of things; the steps do the work.
 */
export async function caseFlow(
  workspaceId: string,
  caseId: string,
): Promise<"closed" | "taken_over" | "in_doubt"> {
  "use workflow";
  let next = await work(workspaceId, caseId);
  while (true) {
    let proposalId: string;
    if ("ask" in next) {
      const askId = await openAskStep(workspaceId, caseId, next.ask);
      const answered = createHook<Record<string, never>>({
        token: `ask:${askId}`,
      });
      await answered;
      answered.dispose();
      const decided = await decisionStep(workspaceId, askId);
      if (!decided) {
        // Woken without an answer: the order changed under the question.
        next = await askAgainStep(workspaceId, caseId, next.ask);
        continue;
      }
      if (decided.choice === "take_over") return "taken_over";
      if (decided.choice === "decline") {
        next = await work(workspaceId, caseId);
        continue;
      }
      // Approved or changed: a person's word passes over the gate's rules.
      // The executor still refuses what cannot be done.
      proposalId = decided.proposalId as string;
    } else {
      const question = await gateStep(workspaceId, caseId, next.proposalId);
      if (question) {
        next = { ask: question };
        continue;
      }
      proposalId = next.proposalId;
    }

    const undo = createHook<Record<string, never>>({
      token: `undo:${proposalId}`,
    });
    const undone = await Promise.race([
      sleep(UNDO).then(() => false),
      undo.then(() => true),
    ]);
    undo.dispose();
    if (undone) {
      next = { ask: await aboutStep(workspaceId, proposalId, "undone") };
      continue;
    }
    let outcome = await executeStep(workspaceId, proposalId);
    while (outcome === "paused") {
      // An admin stopped all runs: the case waits as it is until they resume.
      // The hook is registered before looking again, so a resume between the
      // two is not missed.
      const resumed = createHook<Record<string, never>>({
        token: `resume:${proposalId}`,
      });
      await resumed.getConflict();
      if (await stoppedStep(workspaceId)) await resumed;
      resumed.dispose();
      outcome = await executeStep(workspaceId, proposalId);
    }
    if (outcome === "refused") {
      next = { ask: await aboutStep(workspaceId, proposalId, "unable") };
      continue;
    }
    return outcome === "done" ? "closed" : "in_doubt";
  }
}

/** The agent's turn. If it keeps failing, a person gets the case. */
async function work(workspaceId: string, caseId: string): Promise<Next> {
  try {
    return await agentStep(workspaceId, caseId);
  } catch {
    return { ask: await brokenStep(workspaceId, caseId) };
  }
}

async function agentStep(workspaceId: string, caseId: string): Promise<Next> {
  "use step";
  const found = await withWorkspace(workspaceId, async (tx) => {
    const [c] = await tx
      .select({ replay: cases.replay, createdAt: cases.createdAt })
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
  const run = await runCase({
    workspaceId,
    caseId,
    // The day the customer wrote, so a resumed run sends the same history.
    now: found.createdAt,
    client,
    model: MODEL,
    effort: EFFORT,
  });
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
): Promise<Question> {
  "use step";
  const notes = await withWorkspace(workspaceId, (tx) =>
    tx
      .select({ data: caseEvents.data })
      .from(caseEvents)
      .where(
        and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "tool_result")),
      )
      .orderBy(caseEvents.seq),
  );
  return {
    proposalId: null,
    rule: "broken",
    question: "I couldn't finish this one. What should happen?",
    found: notes.map(({ data }) => {
      const { name, content } = data as { name: string; content: string };
      return `${name}: ${content}`.slice(0, 500);
    }),
    wouldDo: "",
  };
}

async function gateStep(
  workspaceId: string,
  caseId: string,
  proposalId: string,
): Promise<Question | null> {
  "use step";
  return withWorkspace(workspaceId, async (tx) => {
    const verdict = await gate(tx, caseId, proposalId, new Date());
    if (verdict.result === "act") return null;
    const [p] = await tx
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    return {
      proposalId,
      rule: verdict.rule,
      question:
        verdict.result === "refuse"
          ? "The shop would refuse this. What should happen?"
          : `${act(p)}?`,
      found: [verdict.why],
      wouldDo: inWords(p),
    };
  });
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
  question: Question,
): Promise<string> {
  "use step";
  // ponytail: a retry after the commit opens a second ask; the run waits on
  // the newer one and decide refuses the older. A step key would stop it.
  const { id } = await withWorkspace(workspaceId, (tx) =>
    openAsk(tx, { caseId, ...question }),
  );
  return id;
}

async function decisionStep(workspaceId: string, askId: string) {
  "use step";
  const [found] = await withWorkspace(workspaceId, (tx) =>
    tx
      .select({ choice: decisions.choice, proposalId: decisions.proposalId })
      .from(decisions)
      .where(eq(decisions.askId, askId)),
  );
  return found ?? null;
}

/** The order changed: check the proposal again, or put the question again. */
async function askAgainStep(
  workspaceId: string,
  caseId: string,
  question: Question,
): Promise<Next> {
  "use step";
  if (!question.proposalId) return { ask: question };
  await withWorkspace(workspaceId, (tx) =>
    tx
      .update(cases)
      .set({ state: "working" })
      .where(and(eq(cases.id, caseId), eq(cases.state, "waiting"))),
  );
  return { proposalId: question.proposalId };
}

async function executeStep(workspaceId: string, proposalId: string) {
  "use step";
  const outcome = await execute(workspaceId, proposalId);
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
