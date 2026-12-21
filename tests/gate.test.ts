import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { type Tx, withWorkspace } from "@/db/client";
import { limits, shopActions } from "@/db/schema";
import { type GateResult, gate } from "@/gate/gate";
import { currentLimits } from "@/gate/limits";
import { type Proposal, saveProposal } from "@/shop/actions";
import { now, shop } from "./helpers/shop";

const refundHat: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const everything: Partial<Proposal> = {
  lines: [
    { lineId: "o1-stove", quantity: 2 },
    { lineId: "o1-hat", quantity: 1 },
  ],
  amountCents: 10200,
};
const day = 86_400_000;
const workspaceId = sql<string>`current_setting('app.workspace_id', true)`;
/** Earlier money actions on an order, made before this case. Age in days. */
const earlier =
  (orderId: string, ...ages: number[]) =>
  async (tx: Tx) => {
    for (const [i, age] of ages.entries())
      await tx.insert(shopActions).values({
        workspaceId,
        id: `old_${i}`,
        orderId,
        kind: "store_credit",
        amountCents: age < 1 ? 50_000 : 100,
        lines: [],
        createdAt: new Date(now.getTime() - age * day),
      });
  };
const limitsVersion = (version: number, values: object) => async (tx: Tx) => {
  await tx.insert(limits).values({ workspaceId, version, values, author: "o" });
};
const refundLimit = (maxCents: number, alwaysAsk = false) =>
  limitsVersion(1, { refund: { maxCents, alwaysAsk } });

type Row = [
  name: string,
  change: Partial<Proposal>,
  before: ((tx: Tx) => Promise<void>) | null,
  expected: GateResult | { result: "ask" | "refuse"; rule: string },
];
const rows: Row[] = [
  ["inside the rules acts", {}, null, { result: "act" }],
  [
    "what the shop would refuse is refused",
    { amountCents: 99_999 },
    null,
    { result: "refuse", rule: "refused" },
  ],
  [
    "a clause the policy does not have asks",
    { clauses: ["4.1", "9.9"] },
    null,
    { result: "ask", rule: "citation" },
  ],
  [
    "no clause at all asks",
    { clauses: [] },
    null,
    { result: "ask", rule: "citation" },
  ],
  [
    "above the limit asks",
    everything,
    null,
    { result: "ask", rule: "over_limit" },
  ],
  ["exactly the limit acts", {}, refundLimit(2400), { result: "act" }],
  [
    "one cent over asks",
    {},
    refundLimit(2399),
    { result: "ask", rule: "over_limit" },
  ],
  [
    "a replacement counts the price paid for the items",
    {
      action: "replacement",
      lines: [{ lineId: "o1-stove", quantity: 2 }],
      amountCents: null,
    },
    limitsVersion(1, { replacement: { maxCents: 7799, alwaysAsk: false } }),
    { result: "ask", rule: "over_limit" },
  ],
  [
    "an action set to always ask asks",
    {},
    refundLimit(10_000, true),
    { result: "ask", rule: "always_ask" },
  ],
  [
    "two rules match and the earlier wins",
    { ...everything, clauses: ["9.9"] },
    null,
    { result: "ask", rule: "citation" },
  ],
  [
    "a fourth money action for this customer in 90 days asks",
    {},
    earlier("o1", 10, 40, 89),
    { result: "ask", rule: "volume" },
  ],
  [
    "money actions older than 90 days do not count",
    {},
    earlier("o1", 10, 40, 91),
    { result: "act" },
  ],
  [
    "$500 already carried out today asks",
    {},
    earlier("o2", 0),
    { result: "ask", rule: "volume" },
  ],
  [
    "a newer limits version wins",
    everything,
    async (tx) => {
      await limitsVersion(1, { refund: { maxCents: 100, alwaysAsk: true } })(
        tx,
      );
      await limitsVersion(2, {
        refund: { maxCents: 10_200, alwaysAsk: false },
      })(tx);
    },
    { result: "act" },
  ],
  [
    "reply_only acts",
    {
      action: "reply_only",
      orderNumber: null,
      lines: [],
      amountCents: null,
      clauses: [],
    },
    refundLimit(10_000, true),
    { result: "act" },
  ],
];

describe.concurrent("the gate", () => {
  test.for(rows)("%s", async ([, change, before, expected]) => {
    const ws = await shop();
    const result = await withWorkspace(ws, async (tx) => {
      await before?.(tx);
      const { id } = await saveProposal(
        tx,
        "case1",
        { ...refundHat, ...change },
        "agent",
      );
      return gate(tx, "case1", id, now);
    });
    expect(result).toMatchObject(expected);
    if (result.result !== "act") expect(result.why).toMatch(/\w/);
  });

  /** The hat, ordered this many days before the case, late by this many. */
  const lateParcel = async (orderedDaysAgo: number, lateDays: number) => {
    const ordered = new Date(Date.now() - orderedDaysAgo * day);
    const due = new Date(ordered.getTime() + 10 * day);
    const ws = await shop({
      ordered,
      due,
      delivered: new Date(due.getTime() + lateDays * day),
    });
    return withWorkspace(ws, async (tx) => {
      const { id } = await saveProposal(tx, "case1", refundHat, "agent");
      return gate(tx, "case1", id, now);
    });
  };

  test("damage reported after 30 days, with the courier late, asks", async () => {
    expect(await lateParcel(34, 9)).toEqual({
      result: "ask",
      rule: "late_parcel",
      why: "Damage must be reported within 30 days of ordering. This is day 34, but the courier was 9 days late.",
    });
  });

  test("damage reported within 30 days acts, even with the courier late", async () => {
    expect(await lateParcel(25, 9)).toEqual({ result: "act" });
  });

  test("with no limits saved, the policy's own limits hold", async () => {
    const ws = await shop();
    const found = await withWorkspace(ws, currentLimits);
    expect(found).toMatchObject({
      refund: { maxCents: 10_000, alwaysAsk: false },
      store_credit: { maxCents: 3000 },
      replacement: { maxCents: 15_000 },
      cancel_order: { maxCents: 20_000 },
      return_label: { maxCents: null },
      volume: { customerActions90d: 3, workspaceDailyCents: 50_000 },
    });
  });
});
