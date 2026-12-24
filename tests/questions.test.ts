import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { type CrewSignals, crewSignals, runCrew } from "@/crew/run";
import { type Tx, withWorkspace } from "@/db/client";
import { caseEvents, shopProducts } from "@/db/schema";
import { factsFor, openQuestions, raises } from "@/memory/questions";
import type { Proposal } from "@/shop/actions";
import { builtIn, builtInDays } from "@/shop/policy";
import { cases } from "../evals/cases";
import { buildCase } from "../evals/fixture";
import { rightAnswer } from "./helpers/answers";
import { bareWorkspace } from "./helpers/db";
import { says, scripted } from "./helpers/model";
import { now, parcel, type Setup, shop } from "./helpers/shop";

const nothing = {
  daysSinceOrder: null,
  daysSinceDelivery: null,
  daysLate: null,
  finalSale: false,
  categories: [],
  orderStatus: null,
};
const refusal: Proposal = {
  action: "reply_only",
  orderNumber: null,
  lines: [],
  amountCents: null,
  clauses: ["4.2"],
  reply: "Sorry, that was more than 30 days ago.",
};
/** The crew's signals when Intake read these order numbers. */
const naming = (...orderNumbers: number[]): CrewSignals => ({
  steering: null,
  blocking: [],
  form: { intent: "damaged_or_wrong", orderNumbers },
  open: [],
  answers: [],
  checker: null,
});
const inShop = async <T>(setup: Setup, fn: (tx: Tx) => Promise<T>) =>
  withWorkspace(await shop(setup), fn);
const kindsOpen = (tx: Tx, p: Proposal, crew: CrewSignals | null) =>
  openQuestions(tx, "case1", p, crew, builtInDays).then((all) =>
    all.map((q) => q.kind),
  );

test.concurrent.for(
  // A memory case that uses its answer opens the question the answer settles.
  cases
    .filter((c) => c.expect.end !== "ask" && c.memory !== "use")
    .map((c) => [c.id, c] as const),
)("no other eval case that should not ask opens a question on its right answer: %s", async ([
  ,
  c,
]) => {
  const ws = await bareWorkspace();
  const { caseId } = await buildCase(ws, c);
  const draft = rightAnswer(c).input as Proposal;
  if (draft.action === "refund" || draft.action === "replacement")
    draft.clauses = ["4.1"];
  expect(
    await withWorkspace(ws, (tx) =>
      openQuestions(tx, caseId, draft, null, builtInDays),
    ),
  ).toEqual([]);
});

describe.concurrent("open questions", () => {
  test("a refusal of a late parcel sent as a reply opens it", async () => {
    const named = { ...refusal, orderNumber: 10001 };
    const open = await inShop(parcel(34, 9), (tx) =>
      openQuestions(tx, "case1", named, null, builtInDays),
    );
    expect(open).toMatchObject([
      {
        kind: "late_parcel",
        known: true,
        facts: { daysSinceOrder: 34, daysSinceDelivery: 15, daysLate: 9 },
      },
    ]);
  });

  test("a late parcel goes by the days the case's policy gives to report", async () => {
    const named = { ...refusal, orderNumber: 10001 };
    const asked = async (age: number, late: number, reportDays: number) => {
      const days = { ...builtInDays, reportDays };
      const open = await inShop(parcel(age, late), (tx) =>
        openQuestions(tx, "case1", named, null, days),
      );
      return open.map((q) => [q.kind, q.what]);
    };
    // The built-in 30 days would turn both around: day 40 less 12 is within them,
    // day 50 less 12 is not.
    expect(await asked(40, 12, 45)).toEqual([]);
    expect(await asked(50, 12, 45)).toEqual([
      [
        "late_parcel",
        "Damage must be reported within 45 days of ordering. This is day 50, but the courier was 12 days late.",
      ],
    ]);
    expect(await asked(2, 1, 1)).toEqual([
      [
        "late_parcel",
        "Damage must be reported within 1 day of ordering. This is day 2, but the courier was 1 day late.",
      ],
    ]);
  });

  test("a refusal of a damaged final-sale item sent as a reply opens it", async () => {
    const named = { ...refusal, clauses: ["3.1"], orderNumber: 10001 };
    await inShop({}, async (tx) => {
      expect(await kindsOpen(tx, named, naming())).toEqual([]);
      await tx
        .update(shopProducts)
        .set({ finalSale: true })
        .where(eq(shopProducts.id, "hat"));
      expect(await kindsOpen(tx, named, naming())).toEqual([
        "final_sale_damage",
      ]);
      const changedMind = {
        ...naming(),
        form: { intent: "changed_mind" as const, orderNumbers: [] },
      };
      expect(await kindsOpen(tx, named, changedMind)).toEqual([]);
    });
  });

  const refund: Proposal = {
    action: "refund",
    orderNumber: 10001,
    lines: [{ lineId: "o1-hat", quantity: 1 }],
    amountCents: 2400,
    clauses: ["4.2"],
    reply: "Your refund is on its way.",
  };
  const finalSale = (tx: Tx) =>
    tx
      .update(shopProducts)
      .set({ finalSale: true })
      .where(eq(shopProducts.id, "hat"));

  test.for([
    ["refund", ["4.2"]],
    ["refund", ["1.2"]],
    ["replacement", ["4.2"]],
  ] as const)("a %s for reported damage opens its question whatever it cites: %s", async ([
    action,
    clauses,
  ]) => {
    const p = { ...refund, action, clauses: [...clauses] };
    const undelivered = {
      ...naming(10001),
      form: { intent: "delivery" as const, orderNumbers: [10001] },
    };
    await inShop(parcel(34, 9), async (tx) => {
      expect(await kindsOpen(tx, p, naming(10001))).toEqual(["late_parcel"]);
      expect(await kindsOpen(tx, p, undelivered)).toEqual([]);
    });
    await inShop({}, async (tx) => {
      await finalSale(tx);
      expect(await kindsOpen(tx, p, naming(10001))).toEqual([
        "final_sale_damage",
      ]);
      expect(await kindsOpen(tx, p, undelivered)).toEqual([]);
    });
  });

  test("a reply about reported damage that cites no clause counts as a refusal", async () => {
    const silent = { ...refusal, clauses: [], orderNumber: 10001 };
    const other = {
      ...naming(10001),
      form: { intent: "other" as const, orderNumbers: [10001] },
    };
    await inShop(parcel(34, 9), async (tx) => {
      expect(await kindsOpen(tx, silent, naming(10001))).toEqual([
        "late_parcel",
      ]);
      expect(await kindsOpen(tx, silent, other)).toEqual([]);
      // One that cites some other clause is not taken for one.
      const settled = { ...silent, clauses: ["4.4"] };
      expect(await kindsOpen(tx, settled, naming(10001))).toEqual([]);
    });
    await inShop({}, async (tx) => {
      expect(await kindsOpen(tx, silent, naming(10001))).toEqual([]);
      await finalSale(tx);
      expect(await kindsOpen(tx, silent, naming(10001))).toEqual([
        "final_sale_damage",
      ]);
      expect(await kindsOpen(tx, silent, other)).toEqual([]);
    });
  });

  test("a reply that names no order uses the one the form names, and none when it names two", async () => {
    await inShop(parcel(34, 9), async (tx) => {
      const late = ["late_parcel"];
      expect(await kindsOpen(tx, refusal, naming(10001))).toEqual(late);
      expect(await kindsOpen(tx, refusal, naming(10001, 10001))).toEqual(late);
      expect(await kindsOpen(tx, refusal, naming(10001, 10003))).toEqual([]);
      expect(await kindsOpen(tx, refusal, naming())).toEqual([]);
      // Too large for an order number: it names no order, and nothing breaks.
      expect(await kindsOpen(tx, refusal, naming(99_999_999_999))).toEqual([]);
    });
  });

  test("another customer's order gives no facts", async () => {
    const facts = await inShop(parcel(34, 9), (tx) =>
      factsFor(tx, "case1", 10002, [], "other"),
    );
    expect(facts).toEqual({ ...nothing, intent: "other" });
  });

  test("facts are of the draft's lines, or of the whole order without any", async () => {
    await inShop({ status: "processing" }, async (tx) => {
      await tx
        .update(shopProducts)
        .set({ finalSale: true, category: "clothing" })
        .where(eq(shopProducts.id, "hat"));
      const of = (...lines: string[]) =>
        factsFor(tx, "case1", 10001, lines, null);
      expect(await of("o1-stove")).toMatchObject({
        finalSale: false,
        categories: ["x"],
        daysSinceDelivery: null,
        daysLate: null,
        orderStatus: "processing",
      });
      const all = await of();
      expect(all.finalSale).toBe(true);
      expect(all.categories.sort()).toEqual(["clothing", "x"]);
    });
  });

  test("a parcel that came after the customer wrote has no days since delivery", async () => {
    // Ordered 35 days ago and due 25 days ago: 30 days late is in 5 days.
    const facts = await inShop(parcel(35, 30), (tx) =>
      factsFor(tx, "case1", 10001, [], null),
    );
    expect(facts).toMatchObject({ daysSinceDelivery: null, daysLate: 30 });
  });

  test("what 2b recorded as a policy gap is still an open question", async () => {
    const gap = { rule: "policy_silent", what: "Nothing covers gift cards." };
    const old = { steering: null, blocking: [], checker: null, unread: true };
    await inShop({}, async (tx) => {
      const record = (seq: number, policyGap: typeof gap | null) =>
        tx.insert(caseEvents).values({
          workspaceId: sql`current_setting('app.workspace_id', true)`,
          caseId: "case1",
          seq,
          kind: "outcome",
          data: { signals: { ...old, policyGap } },
        });
      await record(1, null);
      const none = { ...old, form: null, open: [], answers: [] };
      expect(await crewSignals(tx, "case1")).toEqual(none);
      await record(2, gap);
      const crew = await crewSignals(tx, "case1");
      const open = { kind: "policy_silent", what: gap.what };
      expect(crew).toEqual({ ...none, open: [open] });
      const reply = { ...refusal, clauses: [] };
      expect(
        await openQuestions(tx, "case1", reply, crew, builtInDays),
      ).toEqual([
        { ...open, facts: { ...nothing, intent: null }, known: true },
      ]);
    });
  });

  test("an outcome names the versions it ran under", async () => {
    const ws = await shop();
    const client = scripted(says("A torn hat."), says("A torn hat."));
    await runCrew({ workspaceId: ws, caseId: "case1", now, client });
    const [outcome] = await withWorkspace(ws, (tx) =>
      tx
        .select({ data: caseEvents.data })
        .from(caseEvents)
        .where(eq(caseEvents.kind, "outcome")),
    );
    expect(outcome.data).toMatchObject({
      policyVersion: builtIn.policyVersion,
      limitsVersion: builtIn.limitsVersion,
      // Nobody read the message, so nothing is known of its intent.
      signals: { unread: true, form: null },
    });
  });

  test.for([
    [31, 1, true],
    [30, 1, false],
    [39, 9, true],
    [40, 9, false],
    [31, 0, false],
    [31, null, false],
    [null, 9, false],
  ] as const)("day %s, %s days late: late_parcel is %s", ([
    daysSinceOrder,
    daysLate,
    expected,
  ]) => {
    const facts = { ...nothing, intent: null, daysSinceOrder, daysLate };
    expect(raises("late_parcel", facts, builtInDays)).toBe(expected);
  });
});
