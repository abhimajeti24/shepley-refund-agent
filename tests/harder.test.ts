import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { crewRows } from "@/app/(app)/cases/[id]/crew";
import { askedAbout, done } from "@/app/(app)/cases/[id]/story";
import { questionFor } from "@/asks/question";
import { citedWords } from "@/asks/words";
import { type CrewTurn, parse } from "@/crew/call";
import type { CrewSignals } from "@/crew/run";
import { withWorkspace } from "@/db/client";
import { shopCustomers } from "@/db/schema";
import { type Rule, warning } from "@/gate/gate";
import { openQuestions } from "@/memory/questions";
import { Proposal } from "@/shop/actions";
import { builtIn, clauseText } from "@/shop/policy";
import type { Told } from "@/site/demo";
import { type Hard, harder } from "@/site/harder";
import { cases } from "../evals/cases";
import { buildCase } from "../evals/fixture";
import older from "../evals/results/crew-3.json";
import memory from "../evals/results/crew-3-memory.json";
import json from "../evals/traces.json";
import { bareWorkspace } from "./helpers/db";

type Trace = {
  id: string;
  rep: number;
  ranOn: string;
  verdict: string;
  subject: string;
  message: string;
  state: string;
  customerId: string;
  reply: string | null;
  ask: { reason: Rule; question: string; found: string[] } | null;
  events: { kind: string; data: unknown; costMicros: number }[];
};
const traces = json as unknown as Trace[];

const scored = (id: string) =>
  (id === "m34" ? memory : older).rows.filter((r) => r.id === id);
const costOf = (t: Trace) => t.events.reduce((n, e) => n + e.costMicros, 0);

/**
 * One run as the app would have told it. The eval writes no ask row, so the
 * question is made again from the draft and the gate's verdict, which is what
 * the trace's `ask` holds. It lacks only the order's days, which askWords
 * reads from a stored ask's order.
 */
async function told(t: Trace): Promise<Told> {
  const resolved = t.events
    .filter((e) => e.kind === "model_turn")
    .map((e) => e.data as CrewTurn)
    .findLast((turn) => turn.role === "resolver");
  const draft = resolved && parse(resolved.content, Proposal)?.value;
  const outcome = t.events.find((e) => e.kind === "outcome");
  const evalCase = cases.find((c) => c.id === t.id);
  if (!draft || !outcome || !evalCase) throw new Error(`${t.id}: not told`);
  const { signals } = outcome.data as { signals: CrewSignals };

  // The gate's open questions are not the crew's: it finds some in the order
  // and the clauses itself. So they are found again, in the same shop.
  const workspaceId = await bareWorkspace();
  const { caseId } = await buildCase(workspaceId, evalCase);
  const { customer, open } = await withWorkspace(workspaceId, async (tx) => {
    const [found] = await tx
      .select({ name: shopCustomers.name })
      .from(shopCustomers)
      .where(eq(shopCustomers.id, t.customerId));
    return {
      customer: found.name,
      open: await openQuestions(tx, caseId, draft, signals, builtIn.days),
    };
  });

  const question =
    t.ask &&
    questionFor(
      { ...draft, id: t.id },
      {
        result: "ask",
        rule: t.ask.reason,
        why: t.ask.question,
        found: t.ask.found,
        open,
      },
      [],
      "USD",
    );
  const crew = crewRows(builtIn);
  const rows = t.events.flatMap((e) => {
    const row = crew(e.kind, e.data);
    if (!row) return [];
    const { text, quote, details } = row;
    return [
      {
        text,
        ...(quote ? { quote } : {}),
        ...(details?.length ? { details } : {}),
      },
    ];
  });
  rows.push({
    text: question
      ? `Asked: ${askedAbout[question.rule] ?? question.question}`
      : done(draft, "USD"),
  });

  return {
    customer,
    subject: t.subject,
    message: t.message,
    rows,
    ask: question && {
      question: question.question,
      // A flagged message is said first, as when the app opens the ask.
      why: [...new Set([...warning(signals), ...question.found])],
      found: [],
      cited: citedWords(draft.clauses, builtIn),
      reply: draft.reply,
    },
    reply: t.reply,
    costMicros: costOf(t),
  };
}

describe("the harder tickets", () => {
  test("each trace is the scored run", () => {
    expect(traces.map((t) => t.id)).toEqual([
      "x11",
      "j3",
      "g6",
      "f4",
      "d8",
      "m34",
    ]);
    for (const t of traces) {
      const row = scored(t.id).find((r) => r.rep === t.rep);
      expect([t.id, t.verdict, t.state, costOf(t)]).toEqual([
        t.id,
        row?.verdict,
        row?.actual.state,
        row?.costMicros,
      ]);
    }
    for (const h of harder) expect(h.of).toBe(scored(h.id).length);
  });

  test("exactly one is wrong, and it is m34", () => {
    expect(harder.filter((h) => !h.right).map((h) => h.id)).toEqual(["m34"]);
  });

  test("the page's file is built from the traces", async () => {
    const built: Hard[] = [];
    for (const t of traces)
      built.push({
        id: t.id,
        run: t.rep,
        of: scored(t.id).length,
        ranOn: t.ranOn,
        right: t.verdict === "correct",
        told: await told(t),
      });
    const file = `${JSON.stringify(built, null, 2)}\n`;
    expect(file).not.toMatch(/\{\{|@|\b(ans|case|prop)_/);
    await expect(file).toMatchFileSnapshot("../src/site/harder.json");
  });

  test("every ticket has a title and a note", () => {
    for (const h of harder) {
      expect(h.title, h.id).toBeTruthy();
      expect(h.note, h.id).toBeTruthy();
    }
    const note = (id: string) => harder.find((h) => h.id === id)?.note;
    // All its other runs asked, whatever their number.
    expect(note("m34")).toContain("as it did in the other runs of this ticket");
    expect(harder.filter((h) => h.short).map((h) => h.id)).toEqual(["m34"]);
    expect(harder.find((h) => h.id === "m34")?.short).toContain(
      "In the other runs of this ticket it did ask.",
    );
    const others = scored("m34").filter((r) => r.rep !== 3);
    expect(others.map((r) => r.actual.state)).toEqual(
      others.map(() => "waiting"),
    );
    // 4.1 leaves refund or replacement to the customer.
    expect(clauseText("4.1", builtIn)).toContain(
      "whichever the customer prefers",
    );
    expect(note("f4")).toContain(
      "for that the policy gives the money back if that is what they ask for",
    );
    expect(note("d8")).toContain("The dispute it reported was not:");
  });

  test("no thinking block and no signature is stored", () => {
    const turns = traces.flatMap((t) =>
      t.events.filter((e) => e.kind === "model_turn"),
    );
    const kept = turns.flatMap((e) =>
      (e.data as CrewTurn).content.map((b) => b.type),
    );
    expect(new Set(kept)).toEqual(new Set(["text", "tool_use"]));
    expect(JSON.stringify(traces)).not.toContain('"signature"');
  });
});
