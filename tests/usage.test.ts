import pg from "pg";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { apiErrors } from "@/api/facts";
import type { PlanName } from "@/billing/plans";
import { billing } from "@/billing/razorpay";
import { month, usage, whenFull } from "@/billing/usage";
import { withWorkspace } from "@/db/client";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { errorAdvice } from "@/site/docs";
import { past } from "./helpers/cases";
import { owner } from "./helpers/db";
import { shop } from "./helpers/shop";

const at = (iso: string) => new Date(iso);
const lastOfDecember = at("2026-12-31T23:59:59.999Z");
const firstOfJanuary = at("2027-01-01T00:00:00.000Z");
const inDecember = at("2026-12-15T12:00:00Z");
const used = (ws: string, now = inDecember) =>
  withWorkspace(ws, (tx) => usage(tx, now));
async function emptyShop() {
  const ws = await shop();
  await owner.query("delete from cases where workspace_id = $1", [ws]);
  return ws;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the month", () => {
  test.each([
    ["2026-12-01T00:00:00.000Z", "2026-12-01", "2027-01-01", "December"],
    ["2026-12-31T23:59:59.999Z", "2026-12-01", "2027-01-01", "December"],
    ["2027-01-01T00:00:00.000Z", "2027-01-01", "2027-02-01", "January"],
    // On the 31st, a month later would be the 3rd of March.
    ["2027-01-31T12:00:00.000Z", "2027-01-01", "2027-02-01", "January"],
    ["2028-02-29T12:00:00.000Z", "2028-02-01", "2028-03-01", "February"],
    // Still December in UTC, wherever the server or the shop is.
    ["2027-01-01T05:00:00.000+05:30", "2026-12-01", "2027-01-01", "December"],
  ])("of %s", (now, from, to, name) =>
    expect(month(at(now))).toEqual({ from: at(from), to: at(to), name }));
});

describe("what counts", () => {
  /** Case 1 of the shop, opened in November and carried out for real at `when`. */
  async function carriedOut(when: Date, proposal: Partial<Proposal> = {}) {
    const ws = await shop({ ordered: at("2026-12-10T09:00:00Z") });
    await owner.query(
      "update cases set created_at = '2026-11-20T09:00:00Z' where workspace_id = $1",
      [ws],
    );
    const { id } = await withWorkspace(ws, (tx) =>
      saveProposal(
        tx,
        "case1",
        {
          action: "refund",
          orderNumber: 10001,
          lines: [{ lineId: "o1-hat", quantity: 1 }],
          amountCents: 2400,
          clauses: [],
          reply: "Done.",
          ...proposal,
        },
        "agent",
      ),
    );
    // The date alone: what waits for the database goes on waiting.
    vi.setSystemTime(when);
    expect(await execute(ws, id)).toBe("done");
    vi.useRealTimers();
    return ws;
  }
  const replyOnly: Partial<Proposal> = {
    action: "reply_only",
    orderNumber: null,
    lines: [],
    amountCents: null,
  };

  test.each<[string, Partial<Proposal>]>([
    ["a refund", {}],
    ["a reply without an action", replyOnly],
  ])("%s, in the month it was carried out and not the one it was opened", async (_, proposal) => {
    const ws = await carriedOut(inDecember, proposal);
    expect(await used(ws, at("2026-11-25T00:00:00Z"))).toEqual({
      closed: 0,
      open: 0,
    });
    expect(await used(ws)).toEqual({ closed: 1, open: 0 });
    expect(await used(ws, firstOfJanuary)).toEqual({ closed: 0, open: 0 });
  });

  test("the last millisecond of a month and the first of the next", async () => {
    const [last, first] = [
      await carriedOut(lastOfDecember),
      await carriedOut(firstOfJanuary),
    ];
    expect(await used(last, lastOfDecember)).toEqual({ closed: 1, open: 0 });
    expect(await used(last, firstOfJanuary)).toEqual({ closed: 0, open: 0 });
    expect(await used(first, lastOfDecember)).toEqual({ closed: 0, open: 0 });
    expect(await used(first, firstOfJanuary)).toEqual({ closed: 1, open: 0 });
  });

  test("taken over, in doubt and samples do not", async () => {
    const ws = await emptyShop();
    await past(ws, 2, { state: "taken_over" });
    // Held back once, and then a person took it over.
    await past(ws, 1, {
      state: "taken_over",
      done: inDecember,
      execution: "refused",
    });
    await past(ws, 2, {
      state: "in_doubt",
      done: inDecember,
      execution: "in_doubt",
    });
    await past(ws, 2, { done: inDecember, sample: true });
    await past(ws, 2, { state: "waiting", sample: true });
    expect(await used(ws)).toEqual({ closed: 0, open: 0 });
  });

  test("every case that is at work or waits is open, whatever month it came in", async () => {
    const ws = await emptyShop();
    const opened = at("2026-08-01T00:00:00Z");
    await past(ws, 1, { state: "working", opened });
    await past(ws, 2, { state: "waiting", opened: inDecember });
    await past(ws, 3, { state: "executing", opened });
    // Stopped by a person or by a changed order: it waits again, once.
    await past(ws, 4, {
      state: "waiting",
      done: inDecember,
      execution: "undone",
    });
    await past(ws, 5, { done: inDecember });
    await past(ws, 6, { done: at("2026-11-30T23:59:59.999Z") });
    expect(await used(ws)).toEqual({ closed: 5, open: 10 });
    expect(await used(ws, firstOfJanuary)).toEqual({ closed: 0, open: 10 });
  });

  test("another shop's cases do not", async () => {
    const [ws, other] = [await emptyShop(), await emptyShop()];
    await past(other, 3, { done: inDecember });
    await past(other, 3, { state: "waiting" });
    expect(await used(ws)).toEqual({ closed: 0, open: 0 });
  });

  test("a case that closes while it is counted is counted once", async () => {
    const ws = await emptyShop();
    const [id] = await past(ws, 1, {
      state: "working",
      done: inDecember,
      execution: "pending",
    });
    const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
    let closes = 0;
    // As soon as a look at the cases has its answer, the case closes.
    vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
      this: pg.Client,
      ...args: unknown[]
    ) {
      const rows = query.apply(this, args);
      const { text } = args[0] as { text?: string };
      if (closes || !text?.startsWith("select") || !text.includes('"cases"'))
        return rows;
      closes++;
      return (rows as Promise<unknown>).then(async (found) => {
        await owner.query(
          `with c as (update cases set state = 'closed' where workspace_id = $1 and id = $2)
           update executions set state = 'done' where workspace_id = $1`,
          [ws, id],
        );
        return found;
      });
    } as never);
    const { closed, open } = await used(ws);
    expect(closes).toBe(1);
    expect(closed + open).toBe(1);
    expect(await used(ws)).toEqual({ closed: 1, open: 0 });
  });
});

describe("the words when it is used up", () => {
  const plansCanChange = (can: boolean) =>
    vi.spyOn(billing, "ready", "get").mockReturnValue(can);
  beforeEach(() => {
    plansCanChange(true);
  });
  const say = (
    plan: PlanName,
    closed: number,
    open: number,
    now = inDecember,
    teamToHave = true,
  ) => whenFull(plan, now, { closed, open }, teamToHave);

  test("name the number, the month and the first day of the next", () => {
    for (const [closed, open] of [
      [50, 0],
      [49, 1],
      [1, 49],
    ])
      expect(say("sandbox", closed, open, lastOfDecember)).toBe(
        "This workspace has used the 50 cases of its plan for December. New tickets are taken again from 1 January (UTC), or on a larger plan.",
      );
    expect(say("sandbox", 50, 0, firstOfJanuary)).toContain(
      "for January. New tickets are taken again from 1 February (UTC)",
    );
  });

  test.each([
    [0, 50],
    [30, 50],
    [0, 120],
  ])("%i closed and %i open: the open ones alone fill it, and may on the 1st too", (closed, open) =>
    expect(say("sandbox", closed, open)).toBe(
      `This workspace has ${open} open cases, and its plan covers 50 in a month. New tickets are taken again on a larger plan, or from 1 January (UTC) if fewer than 50 are open then.`,
    ));

  const used =
    "This workspace has used the 50 cases of its plan for December. New tickets are taken again from 1 January (UTC).";
  const openToo =
    "This workspace has 60 open cases, and its plan covers 50 in a month. New tickets are taken again from 1 January (UTC) if fewer than 50 are open then.";

  test("promise a larger plan only where it takes one more now", () => {
    // Fallen from Team in the middle of a month.
    expect(say("sandbox", 249, 0)).toContain("larger plan");
    expect(say("sandbox", 250, 0)).toBe(used);
    expect(say("sandbox", 210, 40)).toBe(used);
    expect(say("sandbox", 189, 60)).toContain("larger plan");
    expect(say("sandbox", 190, 60)).toBe(openToo);
  });

  test("promise none to a shop that Team is not for", () => {
    expect(say("sandbox", 50, 0, inDecember, false)).toBe(used);
    expect(say("sandbox", 0, 60, inDecember, false)).toBe(openToo);
  });

  test("promise none on the largest", () => {
    expect(say("team", 250, 0)).toBe(
      "This workspace has used the 250 cases of its plan for December. New tickets are taken again from 1 January (UTC).",
    );
    expect(say("team", 0, 250)).toBe(
      "This workspace has 250 open cases, and its plan covers 250 in a month. New tickets are taken again from 1 January (UTC) if fewer than 250 are open then.",
    );
  });

  test("promise none on a copy where plans cannot be changed", () => {
    plansCanChange(false);
    expect(say("sandbox", 50, 0)).toBe(used);
    expect(say("sandbox", 0, 60)).toBe(openToo);
  });

  test("the fixed ones in the docs promise no room that open cases can take", () => {
    expect(apiErrors.plan_full.message).toContain(
      "if the open ones leave room",
    );
    expect(errorAdvice.plan_full).toContain("still open on the first day");
  });
});
