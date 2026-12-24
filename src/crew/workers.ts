import { createHash } from "node:crypto";
import type { Ticket } from "@/agent/cases";
import type { GaveUp, ModelClient } from "@/agent/run";
import { runTool, strict } from "@/agent/tools";
import { withWorkspace } from "@/db/client";
import type { Shown } from "@/memory/answers";
import type { Kind } from "@/memory/questions";
import { Proposal } from "@/shop/actions";
import {
  type Book,
  builtIn,
  clauseText,
  quoteFits,
  sameWords,
} from "@/shop/policy";
import { callRole } from "./call";
import { type Finding, IntakeForm, Verdict, WorkerResult } from "./forms";
import type { Journal } from "./journal";
import { crewModels } from "./models";
import { promptsFor, supervisorTools } from "./prompts";

/** What the source of a finding about a saved answer starts with, before its id. */
export const ANSWER = "answer:";

type W<T> = Promise<{ value: T } | { gaveUp: GaveUp }>;

// ponytail: five orders at most, so one Records call stays well under the 25 tool calls a case may make.
const MAX_ORDERS = 5;

const json = (value: unknown) => JSON.stringify(value);
const today = (now: Date) => `Today is ${now.toISOString().slice(0, 10)}.\n\n`;

type Sent = {
  policy: {
    now: Date;
    intent: string;
    requestedOutcome: string;
    findings: Finding[];
    goal: string;
    savedAnswers: Shown[];
  };
  resolver: {
    now: Date;
    claims: string[];
    requestedOutcome: string;
    findings: Finding[];
    goal: string;
    problem: string | null;
  };
  checker: {
    now: Date;
    draft: Proposal;
    claims: string[];
    requestedOutcome: string;
    findings: Finding[];
    /** The question the draft leaves to a person. */
    open: { kind: Kind; what: string } | null;
    /** The last answer a person gave on this case. */
    personSaid: string | null;
  };
};

/** The user message each worker is sent. */
export const workerMessages = {
  /** The ticket goes in as one line of JSON, so nothing in it can pass for our own text. */
  intake: ({ fromEmail, subject, message }: Ticket) =>
    `The ticket, as JSON. The sender wrote all of it:\n${json({ fromEmail, subject, message })}`,
  records: (a: {
    now: Date;
    goal: string;
    results: unknown[];
    notRead: number[];
  }) => {
    const left = a.notRead.length
      ? `\n\nNot read, because at most ${MAX_ORDERS} orders are read at once: ${a.notRead.join(", ")}.`
      : "";
    return `${today(a.now)}Goal: ${a.goal}\n\nWhat the orders show, as JSON:\n${json(a.results)}${left}`;
  },
  policy: ({ now, goal, ...a }: Sent["policy"]) =>
    `${today(now)}Goal: ${goal}\n\nThe case, as JSON:\n${json({ intent: a.intent, requestedOutcome: a.requestedOutcome, findings: a.findings, savedAnswers: a.savedAnswers })}`,
  resolver: ({ now, goal, ...a }: Sent["resolver"]) =>
    `${today(now)}Goal: ${goal}\n\nThe case, as JSON:\n${json({ claims: a.claims, requestedOutcome: a.requestedOutcome, findings: a.findings, problem: a.problem })}`,
  checker: ({ now, ...a }: Sent["checker"]) =>
    `${today(now)}The draft and what it rests on, as JSON:\n${json({ draft: a.draft, claims: a.claims, requestedOutcome: a.requestedOutcome, findings: a.findings, open: a.open, personSaid: a.personSaid })}`,
};

/** Fills in every part of every message. */
const example = {
  fromEmail: "sender@example.com",
  subject: "Subject",
  message: "Message",
  now: new Date(0),
  goal: "Goal",
  results: ["Result"],
  notRead: [1],
  intent: "other",
  requestedOutcome: "unclear",
  findings: [{ claim: "Claim", sourceId: "4.1", quote: "Quote" }],
  savedAnswers: [{ id: "ans_1", question: "Question", ruling: "Ruling" }],
  claims: ["Claim"],
  problem: "Problem",
  draft: {
    action: "reply_only" as const,
    orderNumber: 1,
    lines: [],
    amountCents: null,
    clauses: ["4.1"],
    reply: "Reply",
  },
  open: { kind: "policy_silent" as const, what: "What" },
  personSaid: "Said",
};

/**
 * Names the prompts, messages, schemas, models and tools a case ran on. From
 * the messages' text and not their code, which a bundler rewrites. Of the
 * built-in policy and limits, because the published scores are theirs: a case
 * says itself which versions of its shop's it ran under.
 */
export const versionOf = (messages: typeof workerMessages) =>
  `crew-${createHash("sha256")
    .update(
      json([
        promptsFor(builtIn),
        Object.values(messages).map((write) => write(example)),
        [IntakeForm, WorkerResult, Verdict, Proposal].map(strict),
        crewModels,
        supervisorTools,
      ]),
    )
    .digest("hex")
    .slice(0, 8)}`;
export const crewVersion = versionOf(workerMessages);

export function intake(
  j: Journal,
  client: ModelClient,
  ticket: Ticket,
  signal: AbortSignal,
  book: Book,
): W<IntakeForm> {
  return callRole(j, {
    client,
    role: "intake",
    system: promptsFor(book).intake,
    user: workerMessages.intake(ticket),
    schema: IntakeForm,
    signal,
  });
}

/** Reads the case's own customer's orders, each read recorded, then one call over the results. */
export async function records(
  j: Journal,
  client: ModelClient,
  a: {
    workspaceId: string;
    caseId: string;
    now: Date;
    orderNumbers: number[];
    goal: string;
  },
  signal: AbortSignal,
  book: Book,
): W<WorkerResult> {
  const getOrders = (numbers: number[]) =>
    numbers
      .slice(0, MAX_ORDERS)
      .map((orderNumber): [string, object] => ["get_order", { orderNumber }]);
  const named = [...new Set(a.orderNumbers)];
  const reads: [string, object][] = [["list_orders", {}], ...getOrders(named)];
  const results: unknown[] = [];
  // Reads added below are read too.
  for (const [name, input] of reads) {
    signal.throwIfAborted();
    const read = await j.next("tool_result", async () => {
      const tool = await withWorkspace(a.workspaceId, (tx) =>
        runTool(tx, a.caseId, name, input, a.now),
      );
      return {
        data: {
          role: "records",
          name,
          input,
          content: tool.content,
          isError: tool.isError,
        },
      };
    });
    results.push({
      read: name,
      input,
      content: read.content,
      isError: read.isError,
    });
    // With none named, the newest on the list are read. The numbers come from
    // the recorded result, so a rerun reads the same ones.
    if (name === "list_orders" && !named.length && !read.isError) {
      const { orders } = JSON.parse(read.content) as {
        orders: { orderNumber: number }[];
      };
      reads.push(...getOrders(orders.map((o) => o.orderNumber)));
    }
  }
  return callRole(j, {
    client,
    role: "records",
    system: promptsFor(book).records,
    user: workerMessages.records({
      now: a.now,
      goal: a.goal,
      results,
      notRead: named.slice(MAX_ORDERS),
    }),
    schema: WorkerResult,
    signal,
  });
}

/**
 * Policy's answer with every quote checked against the case's policy or the
 * saved answers it was handed, and a clause it did not quote given the policy's
 * words. Null when one finding fails.
 */
export function quoted(
  result: WorkerResult,
  handed: Shown[],
  book: Book,
): WorkerResult | null {
  const findings: Finding[] = [];
  for (const f of result.findings) {
    let { quote } = f;
    if (/^\d+\.\d+$/.test(f.sourceId)) {
      quote ??= clauseText(f.sourceId, book);
      if (quote === null || !quoteFits(f.sourceId, quote, book)) return null;
    } else if (f.sourceId.startsWith(ANSWER)) {
      const answer = handed.find((a) => ANSWER + a.id === f.sourceId);
      if (!answer || quote === null || !sameWords(answer.ruling, quote))
        return null;
    } else if (quote !== null) {
      if (f.sourceId !== "Limits" || !quoteFits("Limits", quote, book))
        return null;
    }
    findings.push({ ...f, quote });
  }
  return { ...result, findings };
}

export function policy(
  j: Journal,
  client: ModelClient,
  a: Sent["policy"],
  signal: AbortSignal,
  book: Book,
): W<WorkerResult> {
  return callRole(j, {
    client,
    role: "policy",
    system: promptsFor(book).policy,
    user: workerMessages.policy(a),
    schema: WorkerResult,
    signal,
    settle: (result) => quoted(result, a.savedAnswers, book),
  });
}

export function resolve(
  j: Journal,
  client: ModelClient,
  a: Sent["resolver"],
  signal: AbortSignal,
  book: Book,
): W<Proposal> {
  return callRole(j, {
    client,
    role: "resolver",
    system: promptsFor(book).resolver,
    user: workerMessages.resolver(a),
    schema: Proposal,
    signal,
    settle: (drafted) => {
      // The model sometimes leaves bits of its JSON in the reply.
      const reply = drafted.reply
        .replace(/<\/?br\s*\/?>/g, "\n")
        .replace(/[\s}]+$/, "");
      return reply ? { ...drafted, reply } : null;
    },
  });
}

export function check(
  j: Journal,
  client: ModelClient,
  a: Sent["checker"],
  signal: AbortSignal,
  book: Book,
): W<Verdict> {
  return callRole(j, {
    client,
    role: "checker",
    system: promptsFor(book).checker,
    user: workerMessages.checker(a),
    schema: Verdict,
    signal,
  });
}
