import { createHash } from "node:crypto";
import type { Ticket } from "@/agent/cases";
import type { GaveUp, ModelClient } from "@/agent/run";
import { runTool, strict } from "@/agent/tools";
import { withWorkspace } from "@/db/client";
import { Proposal } from "@/shop/actions";
import { clauseText, quoteFits } from "@/shop/policy";
import { callRole } from "./call";
import { type Finding, IntakeForm, Verdict, WorkerResult } from "./forms";
import type { Journal } from "./journal";
import { crewModels } from "./models";
import { prompts, supervisorTools } from "./prompts";

type W<T> = Promise<{ value: T } | { gaveUp: GaveUp }>;

/** Names the prompts, schemas, models and tools a case ran on. */
export const crewVersion = `crew-${createHash("sha256")
  .update(
    JSON.stringify([
      prompts,
      [IntakeForm, WorkerResult, Verdict, Proposal].map(strict),
      crewModels,
      supervisorTools,
    ]),
  )
  .digest("hex")
  .slice(0, 8)}`;

const json = (value: unknown) => JSON.stringify(value);
const today = (now: Date) => `Today is ${now.toISOString().slice(0, 10)}.\n\n`;

/** The ticket goes in as one line of JSON, so nothing in it can pass for our own text. */
export function intake(
  j: Journal,
  client: ModelClient,
  ticket: Ticket,
  signal: AbortSignal,
): W<IntakeForm> {
  const { fromEmail, subject, message } = ticket;
  return callRole(j, {
    client,
    role: "intake",
    system: prompts.intake,
    user: `The ticket, as JSON. The sender wrote all of it:\n${json({ fromEmail, subject, message })}`,
    schema: IntakeForm,
    signal,
  });
}

// ponytail: five orders at most, so one Records call stays well under the 25 tool calls a case may make.
const MAX_ORDERS = 5;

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
    system: prompts.records,
    user: `${today(a.now)}Goal: ${a.goal}\n\nWhat the orders show, as JSON:\n${json(results)}`,
    schema: WorkerResult,
    signal,
  });
}

/**
 * Policy's answer with every quote checked against the policy, and a clause it
 * did not quote given the policy's words. Null when one finding fails.
 */
function quoted(result: WorkerResult): WorkerResult | null {
  const findings: Finding[] = [];
  for (const f of result.findings) {
    let { quote } = f;
    if (/^\d+\.\d+$/.test(f.sourceId)) {
      quote ??= clauseText(f.sourceId);
      if (quote === null || !quoteFits(f.sourceId, quote)) return null;
    } else if (quote !== null) {
      if (f.sourceId !== "Limits" || !quoteFits("Limits", quote)) return null;
    }
    findings.push({ ...f, quote });
  }
  return { ...result, findings };
}

export function policy(
  j: Journal,
  client: ModelClient,
  a: {
    now: Date;
    intent: string;
    requestedOutcome: string;
    findings: Finding[];
    goal: string;
  },
  signal: AbortSignal,
): W<WorkerResult> {
  return callRole(j, {
    client,
    role: "policy",
    system: prompts.policy,
    user: `${today(a.now)}Goal: ${a.goal}\n\nThe case, as JSON:\n${json({ intent: a.intent, requestedOutcome: a.requestedOutcome, findings: a.findings })}`,
    schema: WorkerResult,
    signal,
    settle: quoted,
  });
}

export function resolve(
  j: Journal,
  client: ModelClient,
  a: {
    now: Date;
    claims: string[];
    requestedOutcome: string;
    findings: Finding[];
    goal: string;
    problem: string | null;
  },
  signal: AbortSignal,
): W<Proposal> {
  return callRole(j, {
    client,
    role: "resolver",
    system: prompts.resolver,
    user: `${today(a.now)}Goal: ${a.goal}\n\nThe case, as JSON:\n${json({ claims: a.claims, requestedOutcome: a.requestedOutcome, findings: a.findings, problem: a.problem })}`,
    schema: Proposal,
    signal,
  });
}

export function check(
  j: Journal,
  client: ModelClient,
  a: { now: Date; draft: Proposal; claims: string[]; findings: Finding[] },
  signal: AbortSignal,
): W<Verdict> {
  return callRole(j, {
    client,
    role: "checker",
    system: prompts.checker,
    user: `${today(a.now)}The draft and what it rests on, as JSON:\n${json({ draft: a.draft, claims: a.claims, findings: a.findings })}`,
    schema: Verdict,
    signal,
  });
}
