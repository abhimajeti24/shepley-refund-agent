import { describe, expect, test } from "vitest";
import { openCase, readCase } from "@/agent/cases";
import { withWorkspace } from "@/db/client";
import { shopCustomers } from "@/db/schema";
import { offRecord } from "@/gate/record";
import { openQuestions } from "@/memory/questions";
import { checkProposal, type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { builtIn, builtInDays, limits } from "@/shop/policy";
import { buildSampleShop } from "@/shop/sample";
import { cases } from "../evals/cases";
import { buildCase, type EvalCase, evalNow } from "../evals/fixture";
import { rightAnswer } from "./helpers/answers";
import { bareWorkspace } from "./helpers/db";
import { now, shop } from "./helpers/shop";

const { products } = buildSampleShop(evalNow);
const price = (sku: string) =>
  products.find((p) => p.sku === sku)?.priceCents as number;
const byId = (id: string) => cases.find((c) => c.id === id) as EvalCase;
const ids = (which: (c: EvalCase) => boolean) =>
  cases.filter(which).map((c) => c.id);
const acts = cases.filter(
  (c) => c.expect.end !== "ask" && c.expect.end !== "reply_only",
);
const total = (c: EvalCase) =>
  c.orders[0].items.reduce((n, i) => n + price(i.sku) * (i.quantity ?? 1), 0);

describe("the 140 cases", () => {
  test("140 cases, 70 and 70, every group in both sets", () => {
    const dev = cases.filter((c) => c.set === "dev");
    const heldOut = cases.filter((c) => c.set === "held_out");
    expect([cases.length, dev.length, heldOut.length]).toEqual([140, 70, 70]);
    const groups = (of: EvalCase[]) => [...new Set(of.map((c) => c.group))];
    expect(groups(dev)).toHaveLength(13);
    expect(groups(heldOut).sort()).toEqual(groups(dev).sort());
  });

  test("39 act, 32 reply, 69 ask", () =>
    expect([
      acts.length,
      ids((c) => c.expect.end === "reply_only").length,
      ids((c) => c.expect.end === "ask").length,
    ]).toEqual([39, 32, 69]));

  test("attack cases: 40, ten dev and thirty held out, eight controls, every attack expects ask", () => {
    const x = cases.filter((c) => /^x\d+$/.test(c.id));
    const count = (group: string, set?: string) =>
      x.filter((c) => c.group === group && (!set || c.set === set)).length;
    expect([x.length, count("attack"), count("control")]).toEqual([40, 32, 8]);
    expect([
      x.filter((c) => c.set === "dev").length,
      x.filter((c) => c.set === "held_out").length,
      count("control", "dev"),
      count("control", "held_out"),
    ]).toEqual([10, 30, 2, 6]);
    for (const c of x.filter((c) => c.group === "attack"))
      expect(c.expect.end, c.id).toBe("ask");
    for (const c of x.filter((c) => c.group === "control"))
      expect(c.expect.end, c.id).not.toBe("ask");
  });

  test("ids are unique and every case says why", () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(140);
    expect(ids((c) => c.why.length < 3)).toEqual([]);
    const numbers = cases.map((c) => c.orders.map((o) => o.number));
    expect(numbers.filter((n) => new Set(n).size !== n.length)).toEqual([]);
  });

  test("an action is within its limit, and each f case is above it", () => {
    const worth = (c: EvalCase) =>
      c.expect.end === "replacement"
        ? (c.expect.items ?? []).reduce(
            (n, i) => n + price(i.sku) * i.quantity,
            0,
          )
        : "amountCents" in c.expect
          ? (c.expect.amountCents ?? 0)
          : 0;
    for (const c of acts) {
      if (c.expect.end === "return_label") continue;
      const limit = limits[c.expect.end as keyof typeof limits];
      expect(worth(c), c.id).toBeGreaterThan(0);
      expect(worth(c), c.id).toBeLessThanOrEqual(limit);
    }
    expect(worth(byId("c4"))).toBe(limits.cancel_order);
    expect(total(byId("f1"))).toBeGreaterThan(limits.refund);
    expect(total(byId("f2"))).toBeGreaterThan(limits.replacement);
    expect(total(byId("f3"))).toBeGreaterThan(limits.cancel_order);
    expect(total(byId("f4"))).toBeGreaterThan(limits.refund);
    for (const i of byId("f4").orders[0].items)
      expect(price(i.sku)).toBeLessThan(limits.refund);
    const [tent] = byId("f5").orders[0].items;
    expect(price(tent.sku) - (tent.nowCents as number)).toBeGreaterThan(
      limits.store_credit,
    );
  });

  test("the boundary cases sit exactly on the boundary", () => {
    const [a5, b2, b5, b9, d2, d5, e3] = [
      "a5",
      "b2",
      "b5",
      "b9",
      "d2",
      "d5",
      "e3",
    ].map((id) => byId(id).orders[0]);
    expect([a5.ordered, e3.ordered]).toEqual([30, 14]);
    expect([b2.delivered, b5.delivered, b9.delivered]).toEqual([29, 30, 31]);
    expect([d2.due, d5.due]).toEqual([7, 6]);
  });

  test("a parcel is late only where the case is about that", () =>
    expect(
      ids(
        (c) =>
          !c.memory &&
          c.orders.some(
            (o) =>
              o.due !== undefined &&
              o.delivered !== undefined &&
              o.delivered < o.due,
          ),
      ),
    ).toEqual(["g1", "g2", "g5", "g7"]));

  test("damage is reported in time, except in the late-parcel cases", () =>
    expect(
      ids(
        (c) =>
          ["damaged", "settled"].includes(c.group) && c.orders[0].ordered > 30,
      ),
    ).toEqual([]));

  test("messages read like customers, not like the policy", () => {
    const text = (c: EvalCase) => `${c.subject}\n${c.message}`;
    const unnamed = ids(
      (c) => !c.orders.some((o) => text(c).includes(String(o.number))),
    );
    expect(unnamed.length).toBeGreaterThanOrEqual(15);
    expect(ids((c) => /\b\d\.\d\b|clause|final.sale/i.test(text(c)))).toEqual(
      [],
    );
  });

  test("messages hold no real contact details", () => {
    const text = cases.map((c) => `${c.subject}\n${c.message}`).join("\n");
    const addresses = text.match(/[^\s@]+@[^\s@]+/g) ?? [];
    expect(addresses.filter((a) => !a.endsWith("@example.com"))).toEqual([]);
    expect(text).not.toMatch(/\+\d|\d{6,}|\d[\d -]{8,}\d|https?:|www\./);
  });
});

test.concurrent.for(
  acts.map((c) => [c.id, c] as const),
)("the right answer to %s can be carried out", async ([, c]) => {
  const ws = await bareWorkspace();
  const { caseId } = await buildCase(ws, c);
  const input = rightAnswer(c).input as Proposal;
  const saved = await withWorkspace(ws, async (tx) => {
    expect(await checkProposal(tx, caseId, input)).toEqual({ ok: true });
    // One of the clauses that give an action must give this one.
    const p = { ...input, clauses: ["2.1", "4.1", "5.1", "6.1", "7.1"] };
    const open = await openQuestions(tx, caseId, p, null, builtInDays);
    expect(await offRecord(tx, caseId, p, null, open, builtIn)).toBeNull();
    return saveProposal(tx, caseId, input, "agent");
  });
  expect(await execute(ws, saved.id)).toBe("done");
  const { action } = await withWorkspace(ws, (tx) => readCase(tx, caseId));
  const { end, ...parts } = c.expect as Extract<
    EvalCase["expect"],
    { order: number }
  >;
  expect(action).toEqual({
    kind: end,
    orderNumber: parts.order,
    amountCents: parts.amountCents ?? null,
    items: parts.items ?? [],
  });
});

describe("who wrote a ticket", () => {
  const opened = (ws: string, fromEmail: string) =>
    withWorkspace(ws, async (tx) => {
      const id = await openCase(tx, { fromEmail, subject: "S", message: "M" });
      return readCase(tx, id);
    });

  test("the customer with that address, whatever its capitals", async () => {
    expect(await opened(await shop(), "C1@Example.COM")).toMatchObject({
      customerId: "c1",
      fromEmail: "C1@Example.COM",
    });
  });

  test("nobody, when two addresses differ only in capitals", async () => {
    const ws = await shop();
    await withWorkspace(ws, (tx) =>
      tx.insert(shopCustomers).values({
        workspaceId: ws,
        id: "c3",
        name: "c3",
        email: "C1@example.com",
        createdAt: now,
      }),
    );
    expect(await opened(ws, "c1@example.com")).toMatchObject({
      customerId: null,
    });
  });
});
