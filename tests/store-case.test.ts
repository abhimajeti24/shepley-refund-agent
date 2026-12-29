import { inspect } from "node:util";
import { eq, sql } from "drizzle-orm";
import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { RetryableError } from "workflow";
import { start } from "workflow/api";
import { openCase } from "@/agent/cases";
import { runTool } from "@/agent/tools";
import { apiCase } from "@/api/cases";
import { openTicket } from "@/api/tickets";
import AskPage from "@/app/(app)/asks/[id]/page";
import { Desk } from "@/app/(app)/asks/keys";
import AsksPage from "@/app/(app)/asks/page";
import { askedAbout, story } from "@/app/(app)/cases/[id]/story";
import { POST as webhook } from "@/app/api/shopify/webhooks/route";
import {
  type Choice,
  changedSince,
  type Facts,
  factsOf,
  openAsk,
} from "@/asks/asks";
import { onFreshOrder } from "@/asks/fresh";
import { askMail } from "@/asks/mail";
import { askDetail, openAsks } from "@/asks/queries";
import { inWords, orderChanged, questionFor } from "@/asks/question";
import { askWords, reasonWords } from "@/asks/words";
import type { Member } from "@/auth/guard";
import type { CrewSignals } from "@/crew/run";
import { type Tx, withWorkspace } from "@/db/client";
import {
  caseEvents,
  cases,
  decisions,
  executions,
  misfits as kept,
  limits,
  shopActions,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import { beforeCrew, beforeSending } from "@/flows/before-crew";
import { answerAsk, undo } from "@/flows/start";
import { gate } from "@/gate/gate";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { type Currency, storeOf } from "@/shop/store";
import { copyFor } from "@/shopify/copy";
import { SHOWN_DAYS } from "@/shopify/queries";
import { namedOrders, orderBehind, unseen } from "@/shopify/seen";
import { refundAtShopify, WORDS } from "../e2e/shopify-stand-in";
import { seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { newEmail, signIn } from "./helpers/auth";
import { owner } from "./helpers/db";
import { shop as sampleShop } from "./helpers/shop";
import { amount, inRupees, lately, orderAtShopify } from "./helpers/shopify";

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
shopify.deliver = (message) => webhook(message);
// No workflow runs here: a start gives a run id, and a wake finds nobody.
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  start: vi.fn(async () => ({ runId: `wrun_${Math.random()}` })),
  resumeHook: vi.fn(async () => {}),
}));
// What Next.js gives a page.
let asker = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asker }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({}),
}));

/** All that was logged. */
let printed: unknown[];
beforeEach(() => {
  printed = [];
  for (const how of ["error", "warn", "info", "log"] as const)
    vi.spyOn(console, how).mockImplementation((...line) => {
      printed.push(line);
    });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  const text = inspect(printed, { depth: 9 });
  for (const secret of [WORDS, "mara", "Mara", "shpat_", "tent", "4242", "UPS"])
    expect(text.includes(secret), `prints ${secret}`).toBe(false);
});
afterAll(() => shopify.close());

type Order = ReturnType<typeof orderAtShopify>;
/** A connected store with these orders, and a ticket of who placed them. */
async function store(
  orders: Order[] = [orderAtShopify()],
  message = "My hat came torn.",
  subject = "Torn hat",
  currency: Currency = "USD",
) {
  const shop = await shopify.ready(currency);
  shop.it.orders = orders;
  const { workspaceId } = shop;
  const caseId = await withWorkspace(workspaceId, (tx) =>
    openCase(tx, { fromEmail: "mara@example.com", subject, message }),
  );
  shop.it.calls = [];
  return {
    ...shop,
    caseId,
    in: <T>(work: (tx: Tx) => Promise<T>) => withWorkspace(workspaceId, work),
    copy: () => copyFor(workspaceId, caseId),
    before: (lastTry = false) => beforeCrew(workspaceId, caseId, lastTry),
    answer: (askId: string, c: Choice) => answerAsk(shop.admin, askId, c),
  };
}
type Store = Awaited<ReturnType<typeof store>>;

const reply: Proposal = {
  action: "reply_only",
  orderNumber: 1007,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "We are looking into it.",
};
const refundHat: Proposal = {
  action: "refund",
  orderNumber: 1007,
  lines: [{ lineId: "100702", quantity: 1 }],
  amountCents: 2333,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
/** Puts a question about this proposal, as the run does. */
const ask = (s: Pick<Store, "in" | "caseId">, p: Proposal | null) =>
  s.in(async (tx) => {
    const made = p && (await saveProposal(tx, s.caseId, p, "crew"));
    const { id } = await openAsk(tx, {
      caseId: s.caseId,
      proposalId: made?.id ?? null,
      rule: "real_shop",
      question: "Go ahead?",
      found: [],
      wouldDo: "",
      restsOn: made && (await orderBehind(tx, s.caseId, made.id)),
    });
    return {
      id,
      proposalId: made?.id ?? "",
      approve: { choice: "approve", proposalHash: made?.hash ?? "" } as const,
      hash: made?.hash ?? "",
    };
  });
/** What the crew leaves on its outcome after it has read the message. */
const readAs = (s: Store, orderNumbers: number[]) => ({
  workspaceId: s.workspaceId,
  caseId: s.caseId,
  seq: 1,
  kind: "outcome" as const,
  data: {
    signals: {
      steering: null,
      blocking: [],
      form: { intent: "damaged_or_wrong", orderNumbers },
      open: [],
      answers: [],
      checker: null,
    } satisfies CrewSignals,
  },
});
const stateOf = (s: Store) =>
  s.in(async (tx) => {
    const [c] = await tx
      .select({ state: cases.state, reply: cases.reply })
      .from(cases)
      .where(eq(cases.id, s.caseId));
    return {
      ...c,
      decided: await tx.$count(decisions),
      claimed: await tx.$count(executions),
      actions: await tx.$count(shopActions),
    };
  });
/** Staff refund this much of an order in Shopify, for one hat. */
function refundAt(order: Order, text: string, payment = "SUCCESS") {
  if (payment === "SUCCESS") {
    order.displayFinancialStatus = "PARTIALLY_REFUNDED";
    order.totalRefundedSet = amount(text);
  }
  order.refunds.push(
    refundAtShopify(
      order.number * 10 + order.refunds.length,
      text,
      [payment],
      [{ lineId: `${order.number}02`, quantity: 1 }],
    ) as Order["refunds"][number],
  );
}
/** The queries that a piece of work sends, but for those of every transaction. */
async function queriesOf(work: () => Promise<unknown>): Promise<string[]> {
  const sent: string[] = [];
  const { default: pg } = await import("pg");
  const spy = vi.spyOn(pg.Client.prototype, "query");
  await work();
  for (const [q] of spy.mock.calls as unknown[][]) {
    const text = typeof q === "string" ? q : (q as { text?: string })?.text;
    if (text && !/^(begin|commit|rollback)|set_config/i.test(text))
      sent.push(text);
  }
  spy.mockRestore();
  return sent;
}
/** What goes to a person before the crew works, or in place of a reply. */
const yours = (rule: string, question: string, found: string[] = []) => ({
  proposalId: null,
  rule,
  question,
  found,
  wouldDo: "",
});
/** Makes the copy older, as time does. */
const age = (s: Store, seconds: number) =>
  owner.query(
    `update shop_customers set copied_at = copied_at - make_interval(secs => $2)
     where workspace_id = $1`,
    [s.workspaceId, seconds],
  );
/** The queries for the store alone. The facts of an order look inside their own. */
const fromStores = (sent: string[]) =>
  sent.filter((q) => /(?<!select 1 )from "stores"/.test(q));

describe("which orders a ticket names", () => {
  test.each<[string, number[]]>([
    ["#1007", [1007]],
    ["Where is order 1007?", [1007]],
    ["ORDER NUMBER 1007 is late", [1007]],
    ["Order no. 1007, please", [1007]],
    ["order no 1007", [1007]],
    ["Order: 1007", [1007]],
    ["order #1007 and Order  #1009.", [1007, 1009]],
    ["order number: 1007", [1007]],
    ["My order\n1007 never came", [1007]],
    ["#1007, #1007 and order 1007", [1007]],
    ["#123456789", [123456789]],
    // Longer than any number of an order.
    ["order 1234567890", []],
    ["#12345678901234", []],
    // Bare numbers, a price, a day, a phone.
    ["I paid 1007 rupees on 12 2026", []],
    ["1007", []],
    ["Call 5550100 or 555 0100", []],
    ["I placed the order 2026-12-01", []],
    ["my order 12.2026", []],
    // Shopify counts from 1001, so none of these is one.
    ["I got my order 3 days ago", []],
    ["your #1 customer", []],
    ["the reorder 1007x and border 1007", []],
    ["", []],
  ])("%j", (text, named) => {
    expect(namedOrders(text)).toEqual(named);
  });

  // A message of any shopper is read here, and nothing else runs meanwhile.
  test.each([
    ["one order and spaces", "order".padEnd(10_000)],
    ["one order number and spaces", "order number".padEnd(10_000)],
    ["one hash and spaces", "#".padEnd(10_000)],
    ["one order and colons", "order".padEnd(10_000, ":")],
    ["orders", "order ".repeat(1_667)],
    ["hashes", "# ".repeat(5_000)],
    ["order no", "order no ".repeat(1_112)],
    ["order number, further apart", "order number  :  ".repeat(589)],
    ["numbers that are none", "order 1234-1-1 ".repeat(667)],
    ["digits", "1".repeat(10_000)],
    ["an order of digits", "order ".padEnd(10_000, "1")],
  ])("a long message is read at once: %s", (_, text) => {
    const began = performance.now();
    expect(namedOrders(text)).toEqual([]);
    expect(performance.now() - began).toBeLessThan(100);
  });

  const reads = (s: Store, orderNumbers: number[]) =>
    s.in((tx) => tx.insert(caseEvents).values(readAs(s, orderNumbers)));
  const missing = (s: Store) => s.in((tx) => unseen(tx, s.caseId));

  test("those of the subject, the message and the crew's form that the copy does not show", async () => {
    const s = await store(
      [orderAtShopify(1007), orderAtShopify(1008)],
      "Order 1008 came, order 1012 did not.",
      "#1007 and #1010",
    );
    await s.copy();
    expect(await missing(s)).toEqual([1010, 1012]);
    // A model can write anything there.
    await reads(s, [1007, 1011, 1010, -4, 0, 99_999_999_999]);
    expect(await missing(s)).toEqual([1010, 1011, 1012]);
    // One that Shopify no longer shows is hidden.
    s.it.orders = [orderAtShopify(1007)];
    await s.copy();
    expect(await missing(s)).toEqual([1008, 1010, 1011, 1012]);
  });

  test("an order of somebody else is not to be seen", async () => {
    const s = await store([orderAtShopify(1007)]);
    await s.copy();
    s.it.customers.push({ email: "other@example.com" });
    const theirs = await s.in((tx) =>
      openCase(tx, {
        fromEmail: "other@example.com",
        subject: "Order 1007",
        message: "Where is it?",
      }),
    );
    await copyFor(s.workspaceId, theirs);
    expect(await s.in((tx) => unseen(tx, theirs))).toEqual([1007]);
    // Nor to someone whom Shopify does not know.
    const nobodys = await s.in((tx) =>
      openCase(tx, {
        fromEmail: "nobody@example.com",
        subject: "Order 1007",
        message: "Where is it?",
      }),
    );
    await copyFor(s.workspaceId, nobodys);
    expect(await s.in((tx) => unseen(tx, nobodys))).toEqual([1007]);
  });

  test("a reply that names no order rests on the one that is meant, when that is clear", async () => {
    const two = [orderAtShopify(1007), orderAtShopify(1008)];
    const behind = async (
      orders: Order[],
      read: number[],
      orderNumber: number | null = null,
    ) => {
      const s = await store(orders);
      await s.copy();
      await reads(s, read);
      return s.in(async (tx) => {
        const draft = { ...reply, orderNumber };
        const { id } = await saveProposal(tx, s.caseId, draft, "crew");
        return orderBehind(tx, s.caseId, id);
      });
    };
    expect(await behind([orderAtShopify(1008)], [])).toBe(1008);
    expect(await behind(two, [1007])).toBe(1007);
    expect(await behind(two, [])).toBeNull();
    expect(await behind(two, [1007, 1008])).toBeNull();
    // The one that is meant cannot be seen, so it is not the other one.
    expect(await behind([orderAtShopify(1008)], [1010])).toBeNull();
    // A draft that names one needs no help.
    expect(await behind(two, [1007], 1008)).toBeNull();
  });

  test("a sample shop has none", async () => {
    const ws = await sampleShop({ message: "Where is order 4711?" });
    expect(await withWorkspace(ws, (tx) => unseen(tx, "case1"))).toEqual([]);
  });
});

describe("before the crew", () => {
  test("a sample shop: one query, and nobody is asked", async () => {
    const ws = await sampleShop({ message: "Where is order 4711?" });
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    let said: unknown;
    const sent = await queriesOf(async () => {
      said = await beforeCrew(ws, "case1", false);
    });
    expect(said).toBeNull();
    expect(sent).toHaveLength(1);
    expect(fromStores(sent)).toHaveLength(1);
    expect(fetched).not.toHaveBeenCalled();
  });

  test("a sample shop whose database is away says nothing of Shopify", async () => {
    const ws = await sampleShop();
    const { default: pg } = await import("pg");
    vi.spyOn(pg.Client.prototype, "query").mockImplementation(() =>
      Promise.reject(new Error("connection lost")),
    );
    await expect(beforeCrew(ws, "case1", true)).rejects.toThrow();
  });

  test("an order that fits is copied, and the crew may go on", async () => {
    const s = await store();
    expect(await s.before()).toBeNull();
    expect(await s.in((tx) => tx.$count(shopOrders))).toBe(1);
    // Every time anew.
    s.it.calls = [];
    expect(await s.before()).toBeNull();
    expect(s.it.calls).toEqual(["Sender", "OneOrder"]);
  });

  test("Shopify does not answer: tried again in 30 seconds, and a person has it after the last try", async () => {
    const s = await store();
    s.it.next = [503, 503];
    const error = await s.before().then(
      () => null,
      (e) => e,
    );
    expect(error).toMatchObject({ name: "RetryableError" });
    const wait = +new Date(error.retryAfter) - Date.now();
    expect(Math.abs(wait - 30_000)).toBeLessThan(2_000);
    expect(error.cause).toBeUndefined();
    expect(await s.before(true)).toEqual(
      yours(
        "shopify_down",
        "I couldn't copy the orders from Shopify, so this one is yours.",
      ),
    );
    expect(await s.before(true)).toBeNull();
    expect(inspect(printed)).toContain("Shopify answered 503");
  });

  test("a copy that fails for another reason goes the same way, and the log says no value", async () => {
    const s = await store();
    s.it.currency = "INR";
    await expect(s.before()).rejects.toMatchObject({ name: "RetryableError" });
    expect(await s.before(true)).toMatchObject({ rule: "shopify_down" });
    expect(inspect(printed)).toContain("another currency");
    // It did answer, and trying again does not help: no words say otherwise.
    s.it.currency = "USD";
    await s.copy();
    const drafted = await ask(s, reply);
    s.it.currency = "INR";
    const said = [
      (await s.before(true))?.question,
      await s.answer(drafted.id, drafted.approve),
      reasonWords.shopify_down,
      askedAbout.shopify_down,
      askMail({ id: "a", rule: "shopify_down" }, null, "first").text,
    ];
    expect(JSON.stringify(said)).not.toMatch(/didn't answer|no answer/);
    expect(said[1]).toMatchObject({
      problem: expect.stringContaining("or take this case over"),
    });
    s.it.currency = "USD";
    // An amount that no row can hold: Postgres quotes it.
    s.it.orders = [
      Object.assign(orderAtShopify(), {
        totalPriceSet: amount("98765432109.00"),
      }),
    ];
    expect(await s.before(true)).toMatchObject({ rule: "shopify_down" });
    expect(inspect(printed)).toContain("out of range");
    expect(inspect(printed)).not.toContain("98765432109");
  });

  test.each([
    [
      "the app was removed",
      async (s: Store) => {
        await shopify.remove(s.address);
      },
    ],
    [
      "a permission is missing",
      async (s: Store) => {
        s.it.denied = ["customerByIdentifier"];
      },
    ],
  ])("%s: a person has it at once", async (_, happens) => {
    const s = await store();
    // Without the message, as if it were late.
    s.it.follower = null;
    await happens(s);
    expect(await s.before()).toEqual(
      yours(
        "store_gone",
        "Shopify no longer lets me in, so this one is yours.",
      ),
    );
  });

  test("an order that does not fit: each reason once, however often it is asked", async () => {
    const [one, two, three] = [1009, 1007, 1008].map(orderAtShopify);
    one.edited = true;
    one.sourceName = "pos";
    two.edited = true;
    const s = await store([one, two, three]);
    const said = yours(
      "does_not_fit",
      "I can't work on orders 1007 and 1009, so this one is yours.",
      [
        "Order 1007 was edited after it was placed.",
        "Order 1009 wasn't paid online.",
        "Order 1009 was edited after it was placed.",
      ],
    );
    expect(await s.before()).toEqual(said);
    expect(await s.before()).toEqual(said);
    const counted = await s.in((tx) =>
      tx
        .select({ caseId: kept.caseId, reason: kept.reason })
        .from(kept)
        .orderBy(kept.reason),
    );
    expect(counted).toEqual([
      { caseId: s.caseId, reason: "edited" },
      { caseId: s.caseId, reason: "not_online" },
    ]);
    // One that Shopify no longer shows is in nobody's way.
    s.it.orders = [two, three];
    expect(await s.before()).toMatchObject({
      question: "I can't work on order 1007, so this one is yours.",
    });
    s.it.orders = [three];
    expect(await s.before()).toBeNull();
  });

  test("an order that nobody can see", async () => {
    const s = await store(undefined, "Where are #1010 and order 1011?");
    expect(await s.before()).toEqual(
      yours(
        "unseen_order",
        "I can't see orders 1010 and 1011 among this customer's orders of the last 60 days.",
      ),
    );
    const t = await store([], "Where is order 1007?");
    expect(await t.before()).toEqual(
      yours(
        "unseen_order",
        "I can't see order 1007 among this customer's orders of the last 60 days.",
      ),
    );
    // A customer without orders who names none is one for the crew.
    const u = await store([], "Do you sell tents?");
    expect(await u.before()).toBeNull();
  });

  test("an order that stops fitting while the crew works is never read out to it", async () => {
    const order = orderAtShopify();
    const s = await store([order]);
    expect(await s.before()).toBeNull();
    const read = (name: string, input: object) =>
      s.in((tx) => runTool(tx, s.caseId, name, input, new Date()));
    expect(await read("list_orders", {})).toMatchObject({ isError: false });
    // Another ticket of the same sender copies meanwhile.
    order.edited = true;
    await s.copy();
    await expect(read("list_orders", {})).rejects.toThrow("does not fit");
    await expect(read("get_order", { orderNumber: 1007 })).rejects.toThrow(
      "does not fit",
    );
    expect(await s.before()).toMatchObject({ rule: "does_not_fit" });
  });
});

describe("the gate of a real shop", () => {
  const judged = (s: Store, p: Proposal, change?: (tx: Tx) => Promise<void>) =>
    s.in(async (tx) => {
      await change?.(tx);
      const { id } = await saveProposal(tx, s.caseId, p, "crew");
      return gate(tx, s.caseId, id, new Date());
    });
  const personApproves = {
    result: "ask",
    rule: "real_shop",
    why: "In a real shop a person approves everything.",
  };
  const refundTent: Proposal = {
    ...refundHat,
    lines: [{ lineId: "100701", quantity: 1 }],
    amountCents: 9720,
  };

  test("a person approves everything, a reply too", async () => {
    const s = await store([lately()]);
    await s.copy();
    expect(await judged(s, reply)).toMatchObject(personApproves);
    expect(await judged(s, { ...reply, orderNumber: null })).toMatchObject(
      personApproves,
    );
    expect(await judged(s, refundTent)).toMatchObject(personApproves);
  });

  test("a saved answer that settles the question lets nothing out either", async () => {
    const order = lately();
    const ago = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString();
    order.processedAt = ago(34);
    Object.assign(order.fulfillments[0], {
      estimatedDeliveryAt: ago(24),
      deliveredAt: ago(15),
    });
    const s = await store([order]);
    await s.copy();
    expect(await judged(s, refundTent)).toMatchObject({ rule: "late_parcel" });
    const answered = async (tx: Tx) => {
      await seedAnswer(tx, lateYes, new Date());
      await tx.insert(caseEvents).values(readAs(s, [1007]));
    };
    const verdict = await judged(s, refundTent, answered);
    expect(verdict).toMatchObject(personApproves);
    // What it settled is not told as if it were open.
    expect(
      questionFor({ ...refundTent, id: "prop1" }, verdict, [], "USD").found,
    ).toEqual([personApproves.why]);
  });

  test("a store that sells in rupees is told of rupees, whatever changes", async () => {
    const order = inRupees(lately());
    const s = await store([order], undefined, undefined, "INR");
    await s.copy();
    const low = async (tx: Tx) => {
      await tx.insert(limits).values({
        workspaceId: s.workspaceId,
        version: 1,
        values: { refund: { maxCents: 1000, alwaysAsk: false } },
        author: "u1",
      });
    };
    expect(await judged(s, refundHat, low)).toMatchObject({
      rule: "over_limit",
      why: "₹23.33 is above the ₹10.00 limit for refunds.",
    });
    const before = await s.in((tx) => factsOf(tx, s.caseId, 1007));
    refundAt(order, "23.33");
    await s.copy();
    expect(
      await s.in((tx) => changedSince(tx, s.caseId, before, 1007)),
    ).toContain("₹23.33 more was refunded.");
    // Its orders fit: nothing takes them for another currency than its own.
    expect(await s.before()).toBeNull();
    // A yes that is held keeps its draft. By hand, as the order has changed.
    const { id, proposalId } = await ask(s, refundHat);
    await s.in((tx) =>
      tx.insert(caseEvents).values({
        workspaceId: s.workspaceId,
        caseId: s.caseId,
        seq: 1,
        kind: "decision",
        data: { askId: id, facts: before },
      }),
    );
    await age(s, 61);
    s.it.next = [503];
    expect(
      await beforeSending(s.workspaceId, proposalId, id, true),
    ).toMatchObject({
      rule: "shopify_down",
      wouldDo: expect.stringContaining("Refund ₹23.33 on order 1007"),
    });
  });

  test("a rule that asks by itself keeps its word", async () => {
    const s = await store([lately()]);
    await s.copy();
    expect(await judged(s, { ...refundTent, clauses: ["9.9"] })).toMatchObject({
      rule: "citation",
    });
    expect(
      await judged(s, { ...refundTent, amountCents: 99_999_999 }),
    ).toMatchObject({ result: "refuse" });
  });

  test("an action on a parcel without a due date says so, a reply does not", async () => {
    const order = lately();
    Object.assign(order.fulfillments[0], {
      displayStatus: "IN_TRANSIT",
      deliveredAt: null,
      estimatedDeliveryAt: null,
    });
    const s = await store([order]);
    await s.copy();
    const credit: Proposal = {
      ...refundHat,
      action: "store_credit",
      lines: [],
      amountCents: 100,
      clauses: ["7.1"],
    };
    // The only one that the rules let through on such a parcel, and only where
    // the prices of today are known.
    const cheaper = async (tx: Tx) => {
      await tx.update(shopProducts).set({ priceCents: 1 });
    };
    expect(await judged(s, credit, cheaper)).toMatchObject({
      result: "ask",
      rule: "no_due_date",
      why: "Shopify gives no date for this parcel, so I can't tell whether it is late.",
    });
    expect(await judged(s, reply)).toMatchObject(personApproves);
    order.fulfillments[0].estimatedDeliveryAt = new Date(
      Date.now() + 86_400_000,
    ).toISOString();
    await s.copy();
    expect(await judged(s, credit, cheaper)).toMatchObject(personApproves);
  });

  test("a sample shop's gate still acts alone, for one query more", async () => {
    const ws = await sampleShop();
    const id = await withWorkspace(ws, async (tx) => {
      const p = { ...reply, orderNumber: 10001 };
      return (await saveProposal(tx, "case1", p, "crew")).id;
    });
    const sent = await queriesOf(() =>
      withWorkspace(ws, async (tx) =>
        expect(await gate(tx, "case1", id, new Date())).toEqual({
          result: "act",
        }),
      ),
    );
    expect(fromStores(sent)).toHaveLength(1);
  });
});

const NOT_YET =
  "Shepley can't do this in Shopify yet. Do it there, then take this case over.";
describe("nothing but a reply, a refund or a cancellation, and only by a person", () => {
  const actions: Proposal[] = [
    { ...refundHat, action: "replacement", amountCents: null },
    { ...refundHat, action: "return_label", amountCents: null },
    { ...refundHat, action: "store_credit", lines: [] },
  ];

  test("no other action can be approved, nor chosen instead", async () => {
    for (const p of actions) {
      const s = await store();
      await s.copy();
      const drafted = await ask(s, p);
      const no = { ok: false, why: "refused", problem: NOT_YET };
      expect(await s.answer(drafted.id, drafted.approve), p.action).toEqual(no);
      expect(
        await s.answer(drafted.id, {
          choice: "change",
          proposal: { ...p, reply: "Another one." },
          seenHash: drafted.hash,
        }),
        p.action,
      ).toEqual(no);
      expect(await stateOf(s)).toMatchObject({ state: "waiting", decided: 0 });
    }
    // Nor on a ticket that nobody drafted for.
    const s = await store();
    await s.copy();
    const empty = await ask(s, null);
    const facts = await s.in((tx) => factsOf(tx, s.caseId, 1007));
    const instead = (proposal: Proposal) =>
      s.answer(empty.id, { choice: "change", proposal, seenHash: "", facts });
    for (const p of actions)
      expect(await instead(p), p.action).toMatchObject({ problem: NOT_YET });
    expect(await instead(refundHat)).toEqual({ ok: true });
  });

  test("a refund can be, as it was drafted and with another amount", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, refundHat);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    const t = await store();
    await t.copy();
    const { id, hash } = await ask(t, refundHat);
    const change = (amountCents: number) =>
      t.answer(id, {
        choice: "change",
        proposal: { ...refundHat, amountCents },
        seenHash: hash,
      });
    expect(await change(14887)).toMatchObject({ why: "refused" });
    expect(await change(2000)).toEqual({ ok: true });
  });

  test("a cancellation can be, for all that is left and while nothing is sent", async () => {
    const all: Proposal = {
      ...refundHat,
      action: "cancel_order",
      lines: [],
      amountCents: 14886,
    };
    const order = orderAtShopify();
    order.fulfillments = [];
    const s = await store([order]);
    await s.copy();
    const drafted = await ask(s, all);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    const t = await store([order]);
    await t.copy();
    const { id, hash } = await ask(t, refundHat);
    const change = (amountCents: number) =>
      t.answer(id, {
        choice: "change",
        proposal: { ...all, amountCents },
        seenHash: hash,
      });
    expect(await change(14885)).toMatchObject({ why: "refused" });
    expect(await change(14886)).toEqual({ ok: true });
    // One that is there already cannot be cancelled.
    const there = await store();
    await there.copy();
    const late = await ask(there, all);
    expect(await there.answer(late.id, late.approve)).toMatchObject({
      why: "refused",
      problem: "Already shipped or cancelled, so it cannot be cancelled.",
    });
  });

  test("a reply can be, also in place of a refund", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, refundHat);
    expect(
      await s.answer(drafted.id, {
        choice: "change",
        proposal: { ...reply, orderNumber: null },
        seenHash: drafted.hash,
      }),
    ).toEqual({ ok: true });
  });

  test("the executor refuses them before it claims anything, even one that was approved", async () => {
    for (const p of actions) {
      const s = await store();
      await s.copy();
      const drafted = await ask(s, p);
      // As if it had been taken before this rule stood.
      await s.in(async (tx) => {
        await tx.insert(decisions).values({
          workspaceId: s.workspaceId,
          askId: drafted.id,
          choice: "approve",
          proposalId: drafted.proposalId,
          proposalHash: drafted.hash,
          userId: s.admin.userId,
        });
        await tx.update(cases).set({ state: "working" });
      });
      for (const askId of [drafted.id, null])
        expect(
          await execute(s.workspaceId, drafted.proposalId, undefined, askId),
          p.action,
        ).toBe("refused");
      expect(await stateOf(s)).toMatchObject({
        state: "working",
        claimed: 0,
        actions: 0,
      });
    }
  });

  test("the executor sends a reply only on a person's word for this very one", async () => {
    const s = await store();
    await s.copy();
    const { id: other } = await s.in((tx) =>
      saveProposal(tx, s.caseId, { ...reply, reply: "Another." }, "crew"),
    );
    const drafted = await ask(s, reply);
    const send = (proposalId: string, askId: string | null) =>
      execute(s.workspaceId, proposalId, undefined, askId);
    // Nobody has answered yet.
    await s.in((tx) => tx.update(cases).set({ state: "working" }));
    expect(await send(drafted.proposalId, drafted.id)).toBe("refused");
    await s.in((tx) => tx.update(cases).set({ state: "waiting" }));
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    expect(await send(drafted.proposalId, null)).toBe("refused");
    expect(await send(drafted.proposalId, "ask_of_nobody")).toBe("refused");
    expect(await send(other, drafted.id)).toBe("refused");
    expect(await stateOf(s)).toMatchObject({ state: "working", claimed: 0 });
    expect(await send(drafted.proposalId, drafted.id)).toBe("done");
    // The step that is tried again finds it done.
    expect(await send(drafted.proposalId, drafted.id)).toBe("done");
    expect(await stateOf(s)).toMatchObject({
      state: "closed",
      reply: reply.reply,
      claimed: 1,
    });
  });

  test("a reply is held against the order as the person saw it, unless it is their own", async () => {
    const own = { ...reply, orderNumber: null, reply: "My own words." };
    for (const [mine, change, outcome] of [
      [false, (o: Order) => refundAt(o, "23.33"), "changed"],
      [false, () => {}, "done"],
      [true, (o: Order) => refundAt(o, "23.33"), "done"],
    ] as const) {
      const order = orderAtShopify();
      const s = await store([order]);
      await s.copy();
      const drafted = await ask(s, reply);
      expect(
        await s.answer(
          drafted.id,
          mine
            ? { choice: "change", proposal: own, seenHash: drafted.hash }
            : drafted.approve,
        ),
      ).toEqual({ ok: true });
      change(order);
      await s.copy();
      const [{ id }] = await s.in((tx) =>
        tx.select({ id: decisions.proposalId }).from(decisions),
      );
      expect(
        await execute(s.workspaceId, id ?? "", undefined, drafted.id),
      ).toBe(outcome);
      expect((await stateOf(s)).state).toBe(
        outcome === "done" ? "closed" : "working",
      );
    }
  });

  test("where it is not clear which order a reply is about, nothing is compared", async () => {
    const unnamed = { ...reply, orderNumber: null };
    for (const [orders, outcome] of [
      [1, "changed"],
      [2, "done"],
    ] as const) {
      const order = orderAtShopify();
      const s = await store([order, orderAtShopify(1008)].slice(0, orders));
      await s.copy();
      const drafted = await ask(s, unnamed);
      expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
      refundAt(order, "23.33");
      await s.copy();
      expect(
        await execute(s.workspaceId, drafted.proposalId, undefined, drafted.id),
      ).toBe(outcome);
    }
  });

  test("nor does a reply go out about an order that is none of theirs now", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, reply);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    s.it.customers = [];
    await s.copy();
    expect(
      await execute(s.workspaceId, drafted.proposalId, undefined, drafted.id),
    ).toBe("changed");
    expect(await stateOf(s)).toMatchObject({ state: "working", reply: null });
  });

  test("right before a yes goes out an old copy is renewed, and only for that", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, reply);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    const send = async (lastTry = false) => {
      s.it.calls = [];
      const { workspaceId } = s;
      const { id, proposalId } = drafted;
      return beforeSending(workspaceId, proposalId, id, lastTry);
    };
    // The yes itself has just copied it.
    expect(await send()).toBeNull();
    expect(s.it.calls).toEqual([]);
    await age(s, 61);
    expect(await send()).toBeNull();
    expect(s.it.calls).toEqual(["Sender", "OneOrder"]);

    await age(s, 61);
    s.it.next = [503];
    await expect(send()).rejects.toThrow(RetryableError);
    // What a person gets keeps the draft, so that they can approve it later.
    const kept = {
      proposalId: drafted.proposalId,
      found: [],
      wouldDo: inWords(reply, "USD"),
    };
    s.it.next = [503];
    expect(await send(true)).toEqual({
      ...yours(
        "shopify_down",
        "I couldn't copy the orders from Shopify, so this one is yours.",
      ),
      ...kept,
    });
    s.it.denied = ["customerByIdentifier"];
    expect(await send()).toEqual({
      ...yours(
        "store_gone",
        "Shopify no longer lets me in, so this one is yours.",
      ),
      ...kept,
    });

    // One that was sent may have gone out, so nobody is asked about it again.
    for (const state of ["pending", "done", "in_doubt"] as const) {
      const row = {
        workspaceId: s.workspaceId,
        id: "begun",
        proposalId: drafted.proposalId,
        state,
        sentAt: state === "pending" ? new Date() : null,
      };
      await s.in((tx) =>
        tx
          .insert(executions)
          .values(row)
          .onConflictDoUpdate({
            target: [executions.workspaceId, executions.id],
            set: { state, sentAt: row.sentAt },
          }),
      );
      expect(await send(), state).toBeNull();
      expect(s.it.calls).toEqual([]);
    }
    // One that was held back can be approved again, and one whose run died after
    // the claim sent nothing. Both wait as long.
    for (const state of ["undone", "refused", "pending"] as const) {
      await s.in((tx) => tx.update(executions).set({ state, sentAt: null }));
      expect(await send(), state).toMatchObject({ rule: "store_gone" });
    }
  });

  test("a yes that was taken back needs no copy, and stays taken back", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, reply);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    expect(await undo(s.admin, drafted.id)).toBe("undone");
    await age(s, 61);
    s.it.denied = ["customerByIdentifier"];
    s.it.calls = [];
    const { id, proposalId } = drafted;
    expect(await beforeSending(s.workspaceId, proposalId, id, true)).toBeNull();
    expect(s.it.calls).toEqual([]);
    expect(await execute(s.workspaceId, proposalId, undefined, id)).toBe(
      "undone",
    );
  });

  test.each([
    ["does not answer", (s: Store) => s.it.next.push(503)],
    ["lets nobody in", (s: Store) => s.it.denied.push("customerByIdentifier")],
  ])("nor is a yes asked about again that is taken back while Shopify %s", async (_, away) => {
    const s = await store();
    await s.copy();
    const { id, proposalId, approve } = await ask(s, reply);
    expect(await s.answer(id, approve)).toEqual({ ok: true });
    await age(s, 61);
    s.it.calls = [];
    s.it.waits = true;
    away(s);
    const sending = beforeSending(s.workspaceId, proposalId, id, true);
    await vi.waitFor(() => expect(s.it.calls).toEqual(["Sender"]), 10_000);
    expect(await undo(s.admin, id)).toBe("undone");
    s.it.waits = false;
    expect(await sending).toBeNull();
  });

  test("in a sample shop it does not matter whose the order is", async () => {
    const ws = await sampleShop();
    const hidden = await withWorkspace(ws, async (tx) => {
      await tx.update(cases).set({ customerId: null });
      return (await factsOf(tx, "case1", 10001)).hidden;
    });
    expect(hidden).toBe(false);
  });

  test("a sample shop's approved reply goes out whatever became of the order", async () => {
    const ws = await sampleShop();
    const in_ = <T>(work: (tx: Tx) => Promise<T>) => withWorkspace(ws, work);
    const drafted = await ask(
      { in: in_, caseId: "case1" },
      { ...reply, orderNumber: 10001 },
    );
    const member = {
      workspaceId: ws,
      userId: "someone",
      role: "admin" as const,
    };
    expect(await answerAsk(member, drafted.id, drafted.approve)).toEqual({
      ok: true,
    });
    await in_((tx) => tx.update(shopOrders).set({ refundedCents: 500 }));
    expect(await execute(ws, drafted.proposalId, undefined, drafted.id)).toBe(
      "done",
    );
  });

  test("a no is no word for it", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, reply);
    expect(
      await s.answer(drafted.id, { choice: "decline", reason: "No." }),
    ).toEqual({ ok: true });
    // Whatever a no is stored with one day.
    await owner.query(
      "update decisions set proposal_id = $2 where ask_id = $1",
      [drafted.id, drafted.proposalId],
    );
    expect(
      await execute(s.workspaceId, drafted.proposalId, undefined, drafted.id),
    ).toBe("refused");
  });

  test("a sample shop's executor still acts on the gate's word, for one query more", async () => {
    const ws = await sampleShop();
    const [id, facts] = await withWorkspace(ws, async (tx) => [
      (
        await saveProposal(
          tx,
          "case1",
          {
            ...refundHat,
            orderNumber: 10001,
            lines: [{ lineId: "o1-hat", quantity: 1 }],
            amountCents: 2400,
          },
          "crew",
        )
      ).id,
      await factsOf(tx, "case1", 10001),
    ]);
    const sent = await queriesOf(async () =>
      expect(await execute(ws, id, undefined, null, facts)).toBe("done"),
    );
    expect(fromStores(sent)).toHaveLength(1);
  });

  test.each([
    "does_not_fit",
    "store_gone",
    "unseen_order",
  ])("%s: a no would only lead back to it", async (rule) => {
    const s = await store();
    const no = { choice: "decline", reason: "Try again." } as const;
    const put = (r: string) =>
      s.in((tx) =>
        openAsk(tx, {
          caseId: s.caseId,
          proposalId: null,
          rule: r,
          question: "Yours.",
          found: [],
          wouldDo: "",
        }),
      );
    const { id } = await put(rule);
    expect(await s.answer(id, no)).toMatchObject({
      problem: "Nothing can carry this on, so a person finishes it.",
    });
  });
  test.each([
    "shopify_down",
    "site_stopped",
    "ai_stopped",
  ])("%s: a no with a reason tries again", async (rule) => {
    const s = await store();
    const { id } = await s.in((tx) =>
      openAsk(tx, {
        caseId: s.caseId,
        proposalId: null,
        rule,
        question: "Yours.",
        found: [],
        wouldDo: "",
      }),
    );
    expect(
      await s.answer(id, { choice: "decline", reason: "Try again." }),
    ).toEqual({ ok: true });
  });
});

describe("what changed on an order", () => {
  const since = (s: Store, before: unknown, number: number | null = 1007) =>
    s.in((tx) => changedSince(tx, s.caseId, before, number));

  test("a reason that came, one that went away, and an order that is gone", async () => {
    const order = orderAtShopify();
    const s = await store([order]);
    await s.copy();
    const facts = () => s.in((tx) => factsOf(tx, s.caseId, 1007));
    const fits = await facts();
    expect(fits).toMatchObject({ misfit: [], hidden: false });
    expect(await since(s, fits)).toEqual([]);

    // Staff refund it, and the bank is still at it.
    refundAt(order, "23.33", "PENDING");
    order.edited = true;
    await s.copy();
    const odd = await facts();
    expect(await since(s, fits)).toEqual([
      "Order 1007 was edited after it was placed.",
      "Order 1007 has a refund that gave no money back, or not yet.",
    ]);
    // The money arrives. What still stands is said with it.
    order.refunds = [];
    refundAt(order, "23.33");
    await s.copy();
    expect(await since(s, odd)).toEqual([
      "$23.33 more was refunded.",
      "1 more of Wool hat was refunded or replaced.",
      "What was in the way on this order is gone.",
      "Order 1007 was edited after it was placed.",
    ]);
    order.edited = false;
    const edited = await facts();
    await s.copy();
    expect(await since(s, edited)).toEqual([
      "What was in the way on this order is gone.",
    ]);

    const seen = await facts();
    s.it.orders = [];
    await s.copy();
    expect(await since(s, seen)).toEqual([
      "The order is no longer among those Shopify shows me.",
    ]);
    // Asked about while it was gone, and back again: nothing got worse.
    const gone = await facts();
    s.it.orders = [order];
    await s.copy();
    expect(await since(s, gone)).toEqual([]);
  });

  test("facts that were stored before these were some count as unchanged", async () => {
    const order = orderAtShopify();
    order.edited = true;
    const s = await store([order]);
    await s.copy();
    const {
      misfit: _,
      hidden: __,
      ...old
    } = await s.in((tx) => factsOf(tx, s.caseId, 1007));
    s.it.orders = [];
    await s.copy();
    expect(await since(s, old satisfies Facts)).toEqual([]);
  });
});

describe("why a question was asked, in the history of its case", () => {
  const history = async (
    s: Pick<Store, "in" | "caseId" | "answer"> & { admin: Member },
    /** Each question's rule, and which draft it is about. */
    asked: [rule: string, draft: number][],
    no: number,
  ) => {
    const drafts = new Map<number, string>();
    for (const [i, [rule, n]] of asked.entries()) {
      const p = { ...reply, orderNumber: null, reply: `Draft ${n}.` };
      const { id } = await s.in(async (tx) => {
        const proposalId =
          drafts.get(n) ?? (await saveProposal(tx, s.caseId, p, "crew")).id;
        drafts.set(n, proposalId);
        return openAsk(tx, {
          caseId: s.caseId,
          proposalId,
          rule,
          question: "Go ahead?",
          // The first one has nothing to compare with.
          found: i ? [orderChanged, "$1.00 more was refunded."] : [],
          wouldDo: "",
        });
      });
      if (i === no)
        expect(
          await s.answer(id, { choice: "decline", reason: "Not this." }),
        ).toEqual({ ok: true });
    }
    const told = await s.in((tx) => story(tx, s.caseId, s.admin));
    return told?.entries
      .map((e) => e.text)
      .filter((t) => t.startsWith("Asked"));
  };

  test("after a no it was asked because of that, whatever else changed", async () => {
    expect(
      await history(
        await store(),
        [
          ["real_shop", 1],
          ["real_shop", 2],
          // This one was put again, and there the order is the reason.
          ["real_shop", 2],
        ],
        0,
      ),
    ).toEqual([
      "Asked: a person approves everything in a real shop",
      "Asked: a person approves everything in a real shop",
      "Asked because the order changed: a person approves everything in a real shop",
    ]);
  });

  test("nor is the order why, where something else held a yes back", async () => {
    expect(
      await history(
        await store(),
        [
          ["real_shop", 1],
          ["shopify_down", 1],
          ["store_gone", 1],
          ["site_stopped", 1],
          ["ai_stopped", 1],
          ["unable", 1],
        ],
        -1,
      ),
    ).toEqual([
      "Asked: a person approves everything in a real shop",
      "Asked: the orders could not be copied from Shopify",
      "Asked: Shopify no longer lets it in",
      "Asked: Shepley was stopped for all shops",
      "Asked: Shepley's AI was stopped",
      "Asked: the shop couldn't carry it out",
    ]);
  });

  test("a sample shop says it only where it is the reason, after a no too", async () => {
    const ws = await sampleShop();
    const admin = {
      workspaceId: ws,
      userId: "someone",
      role: "admin" as const,
    };
    const sample = {
      caseId: "case1",
      admin,
      in: <T>(work: (tx: Tx) => Promise<T>) => withWorkspace(ws, work),
      answer: (askId: string, c: Choice) => answerAsk(admin, askId, c),
    };
    // The gate let the second draft through alone, and the executor held it.
    expect(
      await history(
        sample,
        [
          ["over_limit", 1],
          ["off_record", 2],
        ],
        0,
      ),
    ).toEqual([
      "Asked: over the shop's limit",
      "Asked because the order changed: the order itself doesn't bear it out",
    ]);
  });
});

describe("when a person answers", () => {
  const down =
    "The orders could not be copied from Shopify, so nothing was decided. Try again in a minute, or take this case over.";
  const gone =
    "Shopify no longer lets Shepley in, so the order can't be checked. Take this case over.";
  const refusedWith = (problem: string) => ({
    ok: false,
    why: "refused",
    problem,
  });

  test("an approval sees what staff did a moment ago", async () => {
    const order = orderAtShopify();
    const s = await store([order]);
    await s.copy();
    const drafted = await ask(s, reply);
    refundAt(order, "23.33");
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({
      ok: false,
      why: "facts_changed",
      changes: [
        "$23.33 more was refunded.",
        "1 more of Wool hat was refunded or replaced.",
      ],
    });
    expect(await stateOf(s)).toMatchObject({ state: "waiting", decided: 0 });
  });

  test.each<[string, (s: Store) => void]>([
    [
      "nobody has the sender's address any more",
      (s) => {
        s.it.customers = [];
      },
    ],
    [
      "the sender's address belongs to another customer now",
      (s) => {
        s.it.customers = [
          { email: "new-address@example.com" },
          { email: "mara@example.com" },
        ];
      },
    ],
  ])("%s: the order is none of theirs, and a yes does not count", async (_, change) => {
    const order = orderAtShopify();
    const s = await store([order]);
    await s.copy();
    const drafted = await ask(s, reply);
    refundAt(order, "23.33");
    change(s);
    const changes = ["The order is no longer among those Shopify shows me."];
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({
      ok: false,
      why: "facts_changed",
      changes,
    });
    expect(await stateOf(s)).toMatchObject({ state: "waiting", decided: 0 });
    // The page says it too, for as long as the question waits.
    const detail = await s.in((tx) => askDetail(tx, drafted.id));
    expect(detail?.changes).toEqual(changes);
  });

  test("what a store cannot do yet is refused before Shopify is asked", async () => {
    const s = await store();
    await s.copy();
    s.it.calls = [];
    s.it.next = [503];
    const label: Proposal = {
      ...refundHat,
      action: "return_label",
      amountCents: null,
    };
    const drafted = await ask(s, label);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual(
      refusedWith(NOT_YET),
    );
    const t = await store();
    await t.copy();
    t.it.calls = [];
    t.it.next = [503];
    const other = await ask(t, reply);
    expect(
      await t.answer(other.id, {
        choice: "change",
        proposal: label,
        seenHash: other.hash,
      }),
    ).toEqual(refusedWith(NOT_YET));
    expect([...s.it.calls, ...t.it.calls]).toEqual([]);
  });

  test("Shopify does not answer, or has shut the door: nothing is decided", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, reply);
    s.it.next = [503];
    expect(await s.answer(drafted.id, drafted.approve)).toEqual(
      refusedWith(down),
    );
    s.it.denied = ["customerByIdentifier"];
    expect(await s.answer(drafted.id, drafted.approve)).toEqual(
      refusedWith(gone),
    );
    s.it.denied = [];
    await shopify.remove(s.address);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual(
      refusedWith(gone),
    );
    expect(await stateOf(s)).toMatchObject({ state: "waiting", decided: 0 });
    // To take it over needs no copy.
    expect(await s.answer(drafted.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
  });

  test("declining, and a reply of their own, ask Shopify nothing", async () => {
    for (const c of [
      { choice: "decline", reason: "No." },
      {
        choice: "change",
        proposal: { ...reply, reply: "My own words." },
      },
    ] as const) {
      const s = await store();
      await s.copy();
      const drafted = await ask(s, reply);
      s.it.calls = [];
      s.it.next = [503];
      expect(
        await s.answer(
          drafted.id,
          c.choice === "change" ? { ...c, seenHash: drafted.hash } : c,
        ),
      ).toEqual({ ok: true });
      expect(s.it.calls).toEqual([]);
    }
  });

  test("nor does an answer that comes too late, or from someone who may not", async () => {
    const s = await store();
    await s.copy();
    const drafted = await ask(s, reply);
    s.it.calls = [];
    const viewer = { ...s.admin, role: "viewer" as const };
    expect(await answerAsk(viewer, drafted.id, drafted.approve)).toBe(
      "forbidden",
    );
    expect(await s.answer("ask_of_nobody", drafted.approve)).toBe("not_found");
    expect(s.it.calls).toEqual([]);
    expect(await s.answer(drafted.id, drafted.approve)).toEqual({ ok: true });
    s.it.calls = [];
    s.it.next = [503];
    expect(await s.answer(drafted.id, drafted.approve)).toMatchObject({
      why: "answered",
    });
    expect(s.it.calls).toEqual([]);
  });
});

describe("the page of a question", () => {
  /** Signs someone in who may answer in this workspace. */
  async function opened({ workspaceId }: { workspaceId: string }) {
    const email = newEmail("someone");
    asker = await signIn(email);
    await owner.query(
      `insert into auth.member (id, organization_id, user_id, role, created_at)
       select id, $2, id, 'approver', now() from auth."user" where email = $1`,
      [email, workspaceId],
    );
    onTestFinished(() => {
      asker = new Headers();
    });
  }
  const words = async (page: ReactNode) => {
    const html = await renderToReadableStream(
      createElement(Desk, {} as { children: ReactNode }, page),
    );
    await html.allReady;
    return (await new Response(html).text())
      .replace(/<!--.*?-->/g, "")
      .replace(/<[^>]*>/g, " ")
      .replaceAll("&#x27;", "'")
      .replace(/\s+/g, " ");
  };
  const one = async (id: string) =>
    words(
      await AskPage({
        params: Promise.resolve({ id }),
        searchParams: Promise.resolve({}),
      }),
    );
  const list = async () => words(await AsksPage());
  /** Time passes for the copy, which the database counts, and for the server. */
  async function later(s: Store, seconds: number) {
    await age(s, seconds);
    vi.useFakeTimers({
      now: Date.now() + seconds * 1_000,
      toFake: ["Date"],
    });
  }
  const DOWN =
    "The orders could not be copied from Shopify, so the order below may be out of date.";
  const GONE =
    "Shopify no longer lets Shepley in. The order below is from the last copy.";
  const CHANGED = "The order changed since this was asked:";

  test("it copies when the last copy is older than a minute, and names what changed", async () => {
    const order = orderAtShopify();
    const s = await store([order]);
    await s.copy();
    const { id } = await ask(s, reply);
    await opened(s);
    refundAt(order, "23.33");
    s.it.calls = [];
    for (const show of [() => one(id), list]) {
      const page = await show();
      expect(page).toContain("Go ahead?");
      expect(page).not.toContain(CHANGED);
    }
    expect(s.it.calls).toEqual([]);
    await later(s, 61);
    const page = await one(id);
    expect(page).toContain(
      `${CHANGED} $23.33 more was refunded. 1 more of Wool hat was refunded or replaced.`,
    );
    expect(page).not.toContain(DOWN);
    expect(s.it.calls).toEqual(["Sender", "OneOrder"]);
    // The next look, three seconds later, finds that copy.
    expect(await one(id)).toContain(CHANGED);
    expect(await list()).toContain(CHANGED);
    expect(s.it.calls).toHaveLength(2);
  });

  test("the list's first question is as fresh", async () => {
    const order = orderAtShopify();
    const s = await store([order]);
    await s.copy();
    await ask(s, reply);
    await opened(s);
    order.edited = true;
    await later(s, 61);
    expect(await list()).toContain(
      `${CHANGED} Order 1007 was edited after it was placed.`,
    );
  });

  test("Shopify does not answer: it shows anyway, says so, and asks once a minute", async () => {
    const s = await store();
    await s.copy();
    const { id } = await ask(s, reply);
    await opened(s);
    s.it.next = [503];
    await later(s, 61);
    s.it.calls = [];
    // Two looks at once share one try.
    const both = await Promise.all([one(id), one(id)]);
    for (const page of [...both, await one(id), await list()]) {
      expect(page).toContain(DOWN);
      expect(page).toContain("Go ahead?");
    }
    expect(s.it.calls).toEqual(["Sender"]);
    await later(s, 61);
    expect(await one(id)).not.toContain(DOWN);
    expect(s.it.calls).toEqual(["Sender", "Sender", "OneOrder"]);
  });

  test("an order that is none of the sender's any more is said at every look", async () => {
    const s = await store();
    await s.copy();
    const { id } = await ask(s, reply);
    await opened(s);
    s.it.customers = [];
    await later(s, 61);
    s.it.calls = [];
    for (const show of [() => one(id), list, () => one(id)])
      expect(await show()).toContain(
        `${CHANGED} The order is no longer among those Shopify shows me.`,
      );
    // It takes no copy to say so again.
    expect(s.it.calls).toEqual(["Sender"]);
  });

  test("a copy that worked meanwhile takes the sentence away", async () => {
    const s = await store();
    await s.copy();
    const { id } = await ask(s, reply);
    await opened(s);
    s.it.next = [503];
    await later(s, 61);
    expect(await one(id)).toContain(DOWN);
    vi.useRealTimers();
    await s.copy();
    expect(await one(id)).not.toContain(DOWN);
  });

  test("it waits for Shopify no longer than 8 seconds", async () => {
    const s = await store();
    await s.copy();
    const { id } = await ask(s, reply);
    await opened(s);
    await later(s, 61);
    vi.useRealTimers();
    const asked = vi.spyOn(AbortSignal, "timeout");
    s.it.next = [503];
    await one(id);
    // The first is for the copy as a whole.
    expect(asked.mock.calls[0]).toEqual([8_000]);
  });

  test("a database that was away for a moment is asked again at the next look", async () => {
    const s = await store();
    await s.copy();
    const { id } = await ask(s, reply);
    await later(s, 61);
    const found = await s.in(async (tx) => ({
      detail: await askDetail(tx, id),
      store: await storeOf(tx),
    }));
    const look = () => onFreshOrder(s.workspaceId, async () => found);
    const { default: pg } = await import("pg");
    const away = vi
      .spyOn(pg.Client.prototype, "query")
      .mockImplementation(() => Promise.reject(new Error("connection lost")));
    await expect(look()).rejects.toThrow();
    away.mockRestore();
    s.it.calls = [];
    expect(await look()).toMatchObject({ stale: null });
    expect(s.it.calls).toEqual(["Sender", "OneOrder"]);
  });

  test("the app was removed: the last copy is shown, and it says so", async () => {
    const s = await store();
    await s.copy();
    const { id } = await ask(s, reply);
    await opened(s);
    await shopify.remove(s.address);
    await later(s, 61);
    expect(await one(id)).toContain(GONE);
    expect(await list()).toContain(GONE);
  });

  test("without a customer, or once it is answered, Shopify is asked nothing", async () => {
    const s = await store();
    s.it.customers = [];
    await s.copy();
    const { id } = await ask(s, null);
    await opened(s);
    s.it.calls = [];
    expect(await one(id)).toContain("Go ahead?");
    const t = await store();
    await t.copy();
    const done = await ask(t, reply);
    await opened(t);
    await t.answer(done.id, { choice: "take_over" });
    await later(t, 61);
    t.it.calls = [];
    expect(await one(done.id)).toContain("took over this");
    expect([...s.it.calls, ...t.it.calls]).toEqual([]);
  });

  describe("why there is no order to choose", () => {
    const NONE = `Shopify shows no order of this customer from the last ${SHOWN_DAYS} days.`;
    const NOBODY =
      "Shopify knows no customer with this address, so there is no order to change.";
    const UNKNOWN =
      "The orders could not be copied from Shopify, so they are not known.";
    const SHUT =
      "Shopify no longer lets Shepley in, so the orders are not known.";
    /** Puts what the first copy ended in to a person, as the run does. */
    async function put(
      s: Store,
      question?: Awaited<ReturnType<Store["before"]>>,
    ) {
      const asked = question ?? (await s.before(true));
      if (!asked) throw new Error("the crew may go on");
      await s.in((tx) => openAsk(tx, { caseId: s.caseId, ...asked }));
      await opened(s);
      s.it.calls = [];
    }
    /** What the page reads, for who may answer or who may not. */
    const look = async (s: Store, approver = true) => {
      const { detail, stale } = await onFreshOrder(s.workspaceId, () =>
        s.in(async (tx) => {
          const [first] = await openAsks(tx);
          return {
            detail: await askDetail(tx, first.id, approver),
            store: await storeOf(tx),
          };
        }),
      );
      return {
        says: detail?.noOrder,
        orders: detail?.orders.map((o) => o.number),
        who: detail?.customer,
        stale,
      };
    };
    const nobody = { orders: [], who: "mara@example.com" };

    test("the ticket names an order that is too old", async () => {
      const s = await store([], "Where is order 1003?");
      await put(s);
      expect(await list()).toContain("I can't see order 1003");
      const seen = { says: NONE, orders: [], who: "Mara Example", stale: null };
      expect(await look(s)).toEqual(seen);
      expect(s.it.calls).toEqual([]);
      // Whether there is a newer one by now is not known.
      await later(s, 61);
      s.it.next = [503];
      expect(await look(s)).toEqual({ ...seen, says: UNKNOWN, stale: UNKNOWN });
      expect(await list()).toContain(UNKNOWN);
      await later(s, 61);
      expect(await look(s)).toEqual(seen);
    });

    test("Shopify was away at the first copy: the page asks once a minute until it is known", async () => {
      const s = await store();
      s.it.next = [503];
      await put(s);
      s.it.next = [503];
      const away = { ...nobody, says: UNKNOWN, stale: UNKNOWN };
      expect(await look(s)).toEqual(away);
      expect(await look(s)).toEqual(away);
      expect(await list()).toContain(UNKNOWN);
      // Who may not answer has no form, and reads it too.
      expect(await look(s, false)).toEqual({ ...away, says: null });
      expect(s.it.calls).toEqual(["Sender"]);
      await later(s, 61);
      const there = {
        says: null,
        orders: [1007],
        who: "Mara Example",
        stale: null,
      };
      expect(await look(s)).toEqual(there);
      expect(await look(s)).toEqual(there);
      expect(await list()).not.toContain(UNKNOWN);
      expect(s.it.calls).toEqual(["Sender", "Sender", "OneOrder"]);
    });

    test("it is back, and has nobody with this address: only then the page says so", async () => {
      const s = await store();
      s.it.next = [503];
      await put(s);
      s.it.customers = [];
      const asked = { ...nobody, says: NOBODY, stale: null };
      expect(await look(s)).toEqual(asked);
      expect(await look(s)).toEqual(asked);
      expect(s.it.calls).toEqual(["Sender"]);
      await later(s, 61);
      s.it.next = [503];
      expect(await look(s)).toMatchObject({ says: UNKNOWN, stale: UNKNOWN });
    });

    test("Shopify said so at the first copy: it is asked nothing more", async () => {
      const s = await store([], "Where is order 1003?");
      s.it.customers = [];
      await put(s);
      expect(await look(s)).toEqual({ ...nobody, says: NOBODY, stale: null });
      expect(s.it.calls).toEqual([]);
    });

    test("Shopify lets Shepley in no more, and does again", async () => {
      const s = await store();
      s.it.denied = ["customerByIdentifier"];
      await put(s);
      expect(await look(s)).toEqual({ ...nobody, says: SHUT, stale: SHUT });
      expect(await list()).toContain(SHUT);
      s.it.denied = [];
      await later(s, 61);
      expect(await look(s)).toMatchObject({ says: null, orders: [1007] });
    });

    test("a draft that rests on no order says nothing of any", async () => {
      const s = await store([orderAtShopify(1007), orderAtShopify(1008)]);
      await s.copy();
      await ask(s, { ...reply, orderNumber: null });
      await later(s, 61);
      s.it.next = [503];
      s.it.calls = [];
      expect(await look(s)).toMatchObject({ says: null, stale: null });
      expect(s.it.calls).toEqual(["Sender"]);
    });

    test.each([
      ["undone", "shopify_down"],
      ["unable", "store_gone"],
      // The step broke before it could ask, as when our own database was away.
      ["broken", "broken"],
    ])("%s, after %s: nobody has asked Shopify since", async (rule, first) => {
      const s = await store();
      const about = { proposalId: null, question: "?", found: [], wouldDo: "" };
      for (const r of new Set([first, rule]))
        await put(s, { ...about, rule: r });
      s.it.next = [503];
      expect(await look(s)).toMatchObject({ says: UNKNOWN, stale: UNKNOWN });
      await later(s, 61);
      expect(await look(s)).toMatchObject({ says: null, orders: [1007] });
    });
  });

  test("a sample shop's page says and asks nothing of it", async () => {
    const ws = await sampleShop();
    const in_ = <T>(work: (tx: Tx) => Promise<T>) => withWorkspace(ws, work);
    const { id } = await ask(
      { in: in_, caseId: "case1" },
      { ...reply, orderNumber: 10001 },
    );
    await in_((tx) => tx.update(shopOrders).set({ refundedCents: 500 }));
    await opened({ workspaceId: ws });
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const page = await one(id);
    expect(page).toContain("Go ahead?");
    expect(page).not.toContain(CHANGED);
    expect(fetched).not.toHaveBeenCalled();
  });

  test("why it stopped is in words for every rule of a store", async () => {
    const s = await store();
    await s.copy();
    const why = async (rule: string, p: Proposal | null, found: string[]) => {
      const { id } = await ask(s, p);
      await owner.query("update asks set rule = $2, found = $3 where id = $1", [
        id,
        rule,
        JSON.stringify(found),
      ]);
      const detail = await s.in((tx) => askDetail(tx, id));
      return detail && askWords(detail);
    };
    const said = "In a real shop a person approves everything.";
    expect(await why("real_shop", reply, [said])).toMatchObject({
      why: [said],
    });
    expect(await why("no_due_date", reply, ["No date."])).toMatchObject({
      why: ["No date."],
    });
    for (const rule of [
      "shopify_down",
      "store_gone",
      "site_stopped",
      "ai_stopped",
      "does_not_fit",
      "unseen_order",
    ])
      expect((await why(rule, null, ["A fact."]))?.why, rule).not.toEqual([
        "It needs a person's answer.",
      ]);
  });
});

test("the host forgets what the runs of a store stored, and keeps a sample shop's", async () => {
  const ticket = { from: "mara@example.com", subject: "Hi", message: "Hi." };
  const s = await store();
  const ws = await sampleShop();
  for (const workspaceId of [s.workspaceId, ws])
    await openTicket({ workspaceId, guest: false }, ticket, "key-1");
  const started = vi.mocked(start).mock.calls as unknown as [
    unknown,
    [workspaceId: string],
    { experimental_retention: unknown },
  ][];
  expect(
    started.map(([, [id], options]) => [id, options.experimental_retention]),
  ).toEqual([
    [s.workspaceId, 0],
    [ws, "default"],
  ]);
});

test("once a case's words are deleted the API finds it no more, and the same ticket opens a new one", async () => {
  const ticket = { from: "mara@example.com", subject: "Hi", message: "Hi." };
  const { workspaceId } = await store();
  const send = async () => {
    const sent = await openTicket({ workspaceId, guest: false }, ticket, "k");
    if (typeof sent === "string" || !("caseId" in sent))
      throw new Error("not opened");
    return sent;
  };
  const read = (id: string) =>
    withWorkspace(workspaceId, (tx) => apiCase(tx, id));
  const { caseId } = await send();
  expect(await send()).toEqual({ caseId, repeated: true });
  expect(await read(caseId)).toMatchObject({ id: caseId });

  const removed = (at: string) =>
    owner.query(
      `update stores set removed_at = ${at} where workspace_id = $1`,
      [workspaceId],
    );
  await removed("now() - interval '49 hours'");
  await withWorkspace(workspaceId, (tx) =>
    tx.execute(sql`select blank_case(${caseId})`),
  );
  await removed("null");
  expect(await read(caseId)).toBeNull();
  const again = await send();
  expect(again.repeated).toBe(false);
  expect(again.caseId).not.toBe(caseId);
  expect(await read(again.caseId)).toMatchObject({ id: again.caseId });
});
