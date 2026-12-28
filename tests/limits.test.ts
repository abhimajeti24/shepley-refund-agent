import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import type { Member } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { limits as saved } from "@/db/schema";
import { gate } from "@/gate/gate";
import {
  defaultLimits,
  type Limits,
  LimitsForm,
  limitVersions,
  newestLimits,
  previewLimits,
  saveLimits,
  startingLimits,
} from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import { limitChanges } from "@/lib/changes";
import { type Proposal, saveProposal } from "@/shop/actions";
import type { Currency } from "@/shop/store";
import { bareWorkspace, owner } from "./helpers/db";
import { shop } from "./helpers/shop";

const only = (maxCents: number) => ({ maxCents, alwaysAsk: false });
const refundUpTo = (maxCents: number): Limits => ({
  ...defaultLimits,
  refund: only(maxCents),
});
const save = (
  ws: string,
  next: Limits,
  basedOn: number,
  who: Partial<Member> = {},
) =>
  withWorkspace(ws, (tx) =>
    saveLimits(
      tx,
      { userId: "a1", workspaceId: ws, role: "admin", ...who },
      next,
      basedOn,
    ),
  );
const newest = (ws: string) => withWorkspace(ws, newestLimits);

describe("what a form may hold", () => {
  const holds = (value: unknown, currency: Currency = "USD") =>
    LimitsForm(currency).safeParse(value).success;
  const customers = (customerActions90d: number) => ({
    ...defaultLimits,
    volume: { ...defaultLimits.volume, customerActions90d },
  });
  const aDay = (workspaceDailyCents: number) => ({
    ...defaultLimits,
    volume: { ...defaultLimits.volume, workspaceDailyCents },
  });

  test("the limits every shop starts with", () =>
    expect(LimitsForm("USD").parse(defaultLimits)).toEqual(defaultLimits));

  test("the bounds themselves, and nothing past them", () => {
    for (const cents of [0, 1, 1_000_000])
      expect(holds(refundUpTo(cents)), `${cents}`).toBe(true);
    for (const cents of [-1, 1_000_001, 10.5])
      expect(holds(refundUpTo(cents)), `${cents}`).toBe(false);
    for (const n of [0, 100]) expect(holds(customers(n)), `${n}`).toBe(true);
    for (const n of [-1, 101, 2.5])
      expect(holds(customers(n)), `${n}`).toBe(false);
    for (const cents of [0, 10_000_000])
      expect(holds(aDay(cents)), `${cents}`).toBe(true);
    for (const cents of [-1, 10_000_001, 0.5])
      expect(holds(aDay(cents)), `${cents}`).toBe(false);
  });

  test("in rupees a hundred times as much, and as many actions for one customer", () => {
    for (const [value, ok] of [
      [refundUpTo(100_000_000), true],
      [refundUpTo(100_000_001), false],
      [aDay(1_000_000_000), true],
      [aDay(1_000_000_001), false],
      [customers(100), true],
      [customers(101), false],
    ] as const)
      expect(holds(value, "INR"), JSON.stringify(value)).toBe(ok);
  });

  test("an amount for each action that has one, and for no other", () => {
    for (const action of [
      "refund",
      "store_credit",
      "replacement",
      "cancel_order",
    ])
      expect(
        holds({
          ...defaultLimits,
          [action]: { maxCents: null, alwaysAsk: false },
        }),
        action,
      ).toBe(false);
    expect(holds({ ...defaultLimits, return_label: only(100) })).toBe(false);
    expect(
      holds({
        ...defaultLimits,
        return_label: { maxCents: null, alwaysAsk: true },
      }),
    ).toBe(true);
    // The gate lets a reply through before it looks at limits.
    expect(
      holds({
        ...defaultLimits,
        reply_only: { maxCents: null, alwaysAsk: true },
      }),
    ).toBe(false);
  });
});

describe("saving", () => {
  test.each<Role>(["viewer", "approver"])("not by a %s", async (role) => {
    const ws = await bareWorkspace();
    expect(await save(ws, refundUpTo(5000), 0, { role })).toBe("forbidden");
    expect(await newest(ws)).toEqual({ version: 0, limits: defaultLimits });
  });

  test("the first save is version 1, and one made from an older version is refused", async () => {
    const ws = await bareWorkspace();
    expect(await save(ws, refundUpTo(5000), 0)).toBe("ok");
    expect(await newest(ws)).toEqual({ version: 1, limits: refundUpTo(5000) });
    expect(await save(ws, refundUpTo(6000), 0)).toBe("changed");
    expect(await newest(ws)).toEqual({ version: 1, limits: refundUpTo(5000) });
    expect(await save(ws, refundUpTo(6000), 1)).toBe("ok");
    expect(await newest(ws)).toEqual({ version: 2, limits: refundUpTo(6000) });
  });

  test("two at the same moment: one is saved, the other is told", async () => {
    const ws = await bareWorkspace();
    let second: Promise<unknown> | undefined;
    const first = await withWorkspace(ws, async (tx) => {
      const result = await saveLimits(
        tx,
        { userId: "a1", workspaceId: ws, role: "admin" },
        refundUpTo(5000),
        0,
      );
      // The other one starts before this one is committed.
      second = save(ws, refundUpTo(6000), 0).catch((e) => e);
      await new Promise((done) => setTimeout(done, 500));
      return result;
    });
    expect([first, await second]).toEqual(["ok", "changed"]);
    expect(await newest(ws)).toEqual({ version: 1, limits: refundUpTo(5000) });
  });

  test("the same values make no version", async () => {
    const ws = await bareWorkspace();
    expect(await save(ws, { ...defaultLimits }, 0)).toBe("same");
    expect((await newest(ws)).version).toBe(0);
  });

  test("a store of rupees sets its own: also the numbers that hold until then", async () => {
    const ws = await bareWorkspace();
    await owner.query(
      `insert into stores (workspace_id, address, currency)
       values ($1, $2, 'INR')`,
      [ws, `example-store-${ws.slice(3)}.myshopify.com`],
    );
    // Nobody has seen them, so to choose them is a choice.
    expect(await save(ws, { ...defaultLimits }, 0)).toBe("ok");
    expect(await newest(ws)).toEqual({ version: 1, limits: defaultLimits });
    expect(await save(ws, { ...defaultLimits }, 1)).toBe("same");
  });

  test("a guest's shop keeps so many versions, and a real one any number", async () => {
    const ws = await bareWorkspace();
    await withWorkspace(ws, (tx) =>
      tx.insert(saved).values(
        Array.from({ length: guestLimits.versions }, (_, i) => ({
          workspaceId: ws,
          version: i + 1,
          values: refundUpTo(i),
          author: "a1",
        })),
      ),
    );
    expect(guestLimits.versions).toBe(50);
    expect(await save(ws, refundUpTo(5000), 50, { guest: true })).toBe("full");
    expect((await newest(ws)).version).toBe(50);
    expect(await save(ws, refundUpTo(5000), 50)).toBe("ok");
  });

  test("another shop's limits stay as they are", async () => {
    const [mine, other] = [await bareWorkspace(), await bareWorkspace()];
    expect(await save(mine, refundUpTo(5000), 0)).toBe("ok");
    expect(await newest(other)).toEqual({ version: 0, limits: defaultLimits });
    expect(await withWorkspace(other, limitVersions)).toEqual([]);
    expect(await save(other, refundUpTo(7000), 0)).toBe("ok");
    expect(await newest(mine)).toEqual({
      version: 1,
      limits: refundUpTo(5000),
    });
  });

  test("the versions are listed newest first, each with who saved it", async () => {
    const ws = await bareWorkspace();
    await save(ws, refundUpTo(5000), 0);
    await save(ws, refundUpTo(6000), 1, { userId: "a2" });
    expect(await withWorkspace(ws, limitVersions)).toMatchObject([
      { version: 2, limits: refundUpTo(6000), author: "a2" },
      { version: 1, limits: refundUpTo(5000), author: "a1" },
    ]);
  });
});

const day = 86_400_000;
const refund = (amountCents: number): Proposal => ({
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents,
  clauses: ["4.1"],
  reply: "Done.",
});
const replacing = (lineId: string, quantity: number): Proposal => ({
  ...refund(0),
  action: "replacement",
  lines: [{ lineId, quantity }],
  amountCents: null,
});
/** Drafts on case1 by the crew, unless someone else is named. */
const draft = (ws: string, p: Proposal, author = "crew") =>
  withWorkspace(ws, (tx) => saveProposal(tx, "case1", p, author));
const preview = (ws: string, next: Limits) =>
  withWorkspace(ws, (tx) => previewLimits(tx, next, new Date()));

describe("what a change would have meant", () => {
  test("drafts of $40, $80 and $120, from a limit of $100 to one of $50", async () => {
    const ws = await shop();
    expect(await preview(ws, refundUpTo(5000))).toEqual({
      of: 0,
      more: 0,
      fewer: 0,
    });
    for (const cents of [4000, 8000, 12_000]) await draft(ws, refund(cents));
    expect(await preview(ws, refundUpTo(5000))).toEqual({
      of: 3,
      more: 1,
      fewer: 0,
    });
    expect(await preview(ws, refundUpTo(12_000))).toEqual({
      of: 3,
      more: 0,
      fewer: 1,
    });
    // Measured against the saved limits, not those every shop starts with.
    await save(ws, refundUpTo(4000), 0);
    expect(await preview(ws, refundUpTo(8000))).toEqual({
      of: 3,
      more: 0,
      fewer: 1,
    });
  });

  test("it counts every draft that no person wrote, of the last 90 days, that is not a reply", async () => {
    const ws = await shop();
    await draft(ws, refund(8000), "crew");
    await draft(ws, refund(8000), "agent");
    await draft(ws, refund(8000), "user_1");
    await draft(ws, {
      ...refund(0),
      action: "reply_only",
      orderNumber: null,
      lines: [],
      amountCents: null,
    });
    const ages = [89, 91];
    for (const age of ages) {
      const { id } = await draft(ws, refund(8000));
      await owner.query("update proposals set created_at = $2 where id = $1", [
        id,
        new Date(Date.now() - age * day),
      ]);
    }
    expect(await preview(ws, refundUpTo(5000))).toEqual({
      of: 3,
      more: 3,
      fewer: 0,
    });
  });

  test("another shop's drafts do not count", async () => {
    const [mine, other] = [await shop(), await shop()];
    await draft(other, refund(8000));
    expect((await preview(mine, refundUpTo(5000))).of).toBe(0);
  });

  test("it writes nothing and locks nothing", async () => {
    const ws = await shop();
    await draft(ws, refund(8000));
    await draft(ws, replacing("o1-stove", 2));
    await withWorkspace(ws, async (tx) => {
      // Postgres refuses to write here, and to lock a row.
      await tx.execute(sql`set transaction read only`);
      expect(await previewLimits(tx, refundUpTo(5000), new Date())).toEqual({
        of: 2,
        more: 1,
        fewer: 0,
      });
      const { rows } = await tx.execute(
        sql`select 1 from pg_locks where pid = pg_backend_pid() and locktype = 'advisory'`,
      );
      expect(rows).toEqual([]);
    });
  });

  const none = { maxCents: null, alwaysAsk: false };
  const open: Limits = {
    ...defaultLimits,
    refund: only(1_000_000),
    store_credit: only(1_000_000),
    replacement: only(1_000_000),
    cancel_order: only(1_000_000),
  };
  const strict: Limits = {
    refund: only(5000),
    store_credit: { maxCents: 5000, alwaysAsk: true },
    replacement: only(7799),
    cancel_order: only(20_000),
    return_label: { maxCents: null, alwaysAsk: true },
    reply_only: none,
    volume: defaultLimits.volume,
  };
  const other = (change: Partial<Proposal>): Proposal => ({
    ...refund(0),
    lines: [],
    ...change,
  });
  // Citing the built-in policy: an own clause stops a draft before its limit.
  test.each<[string, Proposal, boolean]>([
    ["a refund of $40", refund(4000), false],
    ["a refund of exactly the limit", refund(5000), false],
    ["a refund one cent above it", refund(5001), true],
    ["a refund of $80", refund(8000), true],
    ["a refund of $120", refund(12_000), true],
    [
      "store credit, always asked about",
      other({ action: "store_credit", amountCents: 100 }),
      true,
    ],
    ["a replacement of a $24 hat", replacing("o1-hat", 1), false],
    ["a replacement of two stoves at $39", replacing("o1-stove", 2), true],
    [
      "a return label, always asked about",
      { ...replacing("o1-hat", 1), action: "return_label" },
      true,
    ],
    [
      "a cancellation of exactly the limit",
      other({ action: "cancel_order", amountCents: 20_000 }),
      false,
    ],
  ])("a draft that cites the built-in policy stops at the gate exactly when the preview counted it: %s", async (_, p, stopped) => {
    const status = p.action === "cancel_order" ? "processing" : "delivered";
    const ws = await shop({ status });
    await owner.query(
      "update shop_orders set total_cents = 20000 where workspace_id = $1",
      [ws],
    );
    const { id } = await draft(ws, p);
    await save(ws, open, 0);
    const n = stopped ? 1 : 0;
    expect(await preview(ws, strict)).toEqual({ of: 1, more: n, fewer: 0 });
    expect(await save(ws, strict, 1)).toBe("ok");
    expect(await preview(ws, open)).toEqual({ of: 1, more: 0, fewer: n });

    const verdict = await withWorkspace(ws, (tx) =>
      gate(tx, "case1", id, new Date()),
    );
    // These amounts are made up, so the order's record stops what a limit lets by.
    const rule = "rule" in verdict ? verdict.rule : "none";
    expect(
      stopped ? ["over_limit", "always_ask"] : ["none", "off_record"],
    ).toContain(rule);
  });
});

describe("a change in words", () => {
  test("only what changed, an amount without needless cents", () => {
    expect(limitChanges(defaultLimits, { ...defaultLimits }, "USD")).toEqual(
      [],
    );
    expect(limitChanges(defaultLimits, refundUpTo(5000), "USD")).toEqual([
      "Refund: $100 to $50",
    ]);
    expect(
      limitChanges(refundUpTo(1250), refundUpTo(1_000_000), "USD"),
    ).toEqual(["Refund: $12.50 to $10,000"]);
  });

  test("always ask, on and off", () => {
    const asks: Limits = {
      ...defaultLimits,
      return_label: { maxCents: null, alwaysAsk: true },
    };
    expect(limitChanges(defaultLimits, asks, "USD")).toEqual([
      "Return labels: always ask",
    ]);
    expect(limitChanges(asks, defaultLimits, "USD")).toEqual([
      "Return labels: no longer always ask",
    ]);
  });

  test("everything at once, in the order of the screen", () => {
    expect(
      limitChanges(
        defaultLimits,
        {
          refund: { maxCents: 0, alwaysAsk: true },
          store_credit: only(4000),
          replacement: only(4001),
          cancel_order: only(4200),
          return_label: { maxCents: null, alwaysAsk: true },
          reply_only: { maxCents: null, alwaysAsk: false },
          volume: { customerActions90d: 5, workspaceDailyCents: 100_000 },
        },
        "USD",
      ),
    ).toEqual([
      "Refund: $100 to $0",
      "Refund: always ask",
      "Store credit: $30 to $40",
      "Replacement: $150 to $40.01",
      "Cancelling an order: $200 to $42",
      "Return labels: always ask",
      "Actions for one customer in 90 days: 3 to 5",
      "Total for one day: $500 to $1,000",
    ]);
  });

  test("in rupees, and the first that a store of rupees saves", () => {
    expect(
      limitChanges(refundUpTo(500_000), refundUpTo(15_000_050), "INR"),
    ).toEqual(["Refund: ₹5,000 to ₹1,50,000.50"]);
    expect(
      limitChanges(startingLimits("INR"), refundUpTo(500_000), "INR"),
    ).toEqual(["Set for the first time."]);
    expect(startingLimits("USD")).toEqual(defaultLimits);
  });
});
