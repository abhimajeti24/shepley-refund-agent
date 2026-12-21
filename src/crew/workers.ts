import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Ticket } from "@/agent/cases";
import type { GaveUp, ModelClient } from "@/agent/run";
import { Ask, runTool, strict } from "@/agent/tools";
import { withWorkspace } from "@/db/client";
import { Proposal } from "@/shop/actions";
import { callRole } from "./call";
import { type Finding, IntakeForm, Verdict, WorkerResult } from "./forms";
import type { Journal } from "./journal";
import { crewModels } from "./models";
import { prompts } from "./prompts";

export { prompts };

type W<T> = Promise<{ value: T } | { gaveUp: GaveUp }>;

const supervisorInputs = {
  records: z.object({
    goal: z.string().describe("What you need to know from the orders."),
    orderNumbers: z.array(z.int()).describe("The orders to read."),
  }),
  policy: z.object({
    goal: z.string().describe("What you need the policy to settle."),
  }),
  draft: z.object({
    goal: z
      .string()
      .describe(
        "What the Resolver should do. If the last draft was refused, say why.",
      ),
  }),
  ask_person: Ask,
};

const supervisorDescriptions: Record<keyof typeof supervisorInputs, string> = {
  records:
    "Reads the customer's orders and reports what they show, in findings and unknowns. Only the customer's own orders can be read: another number is reported as missing.",
  policy:
    "Finds the policy clauses that apply, quoted word for word, from the form and what records found. Reports where the policy is silent or two clauses disagree.",
  draft:
    "Has the Resolver write one action with a reply, from the findings so far. The draft is checked by the shop's system and by the Checker, and you are told the result. An accepted draft ends the case.",
  ask_person:
    "Finish the ticket by handing it to a person at the shop. They see your question, what you found and what you would do.",
};

export const supervisorTools: Anthropic.Tool[] = Object.entries(
  supervisorInputs,
).map(([name, schema]) => ({
  name,
  description: supervisorDescriptions[name as keyof typeof supervisorInputs],
  input_schema: strict(schema),
  strict: true,
}));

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
  const reads: [string, object][] = [
    ["list_orders", {}],
    ...[...new Set(a.orderNumbers)]
      .slice(0, MAX_ORDERS)
      .map((orderNumber): [string, object] => ["get_order", { orderNumber }]),
  ];
  const results: unknown[] = [];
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
  }
  return callRole(j, {
    client,
    role: "records",
    system: prompts.records,
    user: `Today is ${a.now.toISOString().slice(0, 10)}.\n\nGoal: ${a.goal}\n\nWhat the orders show, as JSON:\n${json(results)}`,
    schema: WorkerResult,
    signal,
  });
}

export function policy(
  j: Journal,
  client: ModelClient,
  a: {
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
    user: `Goal: ${a.goal}\n\nThe case, as JSON:\n${json({ intent: a.intent, requestedOutcome: a.requestedOutcome, findings: a.findings })}`,
    schema: WorkerResult,
    signal,
  });
}

export function resolve(
  j: Journal,
  client: ModelClient,
  a: {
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
    user: `Goal: ${a.goal}\n\nThe case, as JSON:\n${json({ claims: a.claims, requestedOutcome: a.requestedOutcome, findings: a.findings, problem: a.problem })}`,
    schema: Proposal,
    signal,
  });
}

export function check(
  j: Journal,
  client: ModelClient,
  a: { draft: Proposal; claims: string[]; findings: Finding[] },
  signal: AbortSignal,
): W<Verdict> {
  return callRole(j, {
    client,
    role: "checker",
    system: prompts.checker,
    user: `The draft and what it rests on, as JSON:\n${json({ draft: a.draft, claims: a.claims, findings: a.findings })}`,
    schema: Verdict,
    signal,
  });
}
