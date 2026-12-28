import { eq, sql } from "drizzle-orm";
import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { apiCase } from "@/api/cases";
import {
  previewLimitsAction,
  saveLimitsAction,
} from "@/app/(app)/(settings)/limits/actions";
import LimitsPage from "@/app/(app)/(settings)/limits/page";
import AskPage from "@/app/(app)/asks/[id]/page";
import { FinishForm, notFilled, read } from "@/app/(app)/asks/finish";
import { Desk } from "@/app/(app)/asks/keys";
import { crewRows, proposed } from "@/app/(app)/cases/[id]/crew";
import { done, story } from "@/app/(app)/cases/[id]/story";
import CasesPage from "@/app/(app)/cases/page";
import OrderPage from "@/app/(app)/shop/[number]/page";
import { changedSince, decide, factsOf, openAsk } from "@/asks/asks";
import { askMail } from "@/asks/mail";
import { askDetail } from "@/asks/queries";
import { questionFor } from "@/asks/question";
import type { Role } from "@/auth/roles";
import type { CrewSignals } from "@/crew/run";
import { type Tx, withWorkspace } from "@/db/client";
import {
  caseEvents,
  cases,
  executions,
  limits,
  shopActions,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import { gate } from "@/gate/gate";
import { defaultLimits, type Limits } from "@/gate/limits";
import { exportOf } from "@/leaving/export";
import { limitChanges } from "@/lib/changes";
import { type Proposal, saveProposal } from "@/shop/actions";
import { newestBook } from "@/shop/book";
import { type Currency, currencyOf } from "@/shop/store";
import { person, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";
import { type Setup, shop } from "./helpers/shop";

// What Next.js gives a page.
let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({}),
}));

const workspaceId = sql<string>`current_setting('app.workspace_id', true)`;
/** A price long enough to be grouped, and grouped in another way in rupees. */
const LONG = 123_456_750;

/**
 * The shop of the tests, whose hat costs a great deal. In dollars it is a sample
 * shop. In rupees it is a store, copied a moment ago.
 */
async function shopIn(currency: Currency, setup: Setup = {}) {
  const ws = await shop(setup);
  await withWorkspace(ws, async (tx) => {
    await tx
      .update(shopProducts)
      .set({ priceCents: LONG })
      .where(eq(shopProducts.id, "hat"));
    await tx
      .update(shopOrderLines)
      .set({ unitCents: LONG })
      .where(eq(shopOrderLines.id, "o1-hat"));
    await tx.update(shopOrders).set({ totalCents: LONG + 7800 });
  });
  if (currency === "INR") await sells(ws, currency);
  return ws;
}
/** Makes it the workspace of a store that sells in this. Null: never connected. */
async function sells(ws: string, currency: Currency | null) {
  await owner.query(
    `insert into stores (workspace_id, address, currency, connected_at, policy_confirmed_at)
     values ($1, $2, $3, case when $3::text is not null then now() end, now())`,
    [ws, `example-store-${ws.slice(3)}.myshopify.com`, currency],
  );
  await owner.query(
    "update shop_customers set copied_at = now() where workspace_id = $1",
    [ws],
  );
}

const refund: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: LONG,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const stove: Proposal = {
  ...refund,
  lines: [{ lineId: "o1-stove", quantity: 1 }],
  amountCents: 3900,
};
const credit: Proposal = {
  ...refund,
  action: "store_credit",
  lines: [],
  amountCents: 800,
  clauses: ["7.1"],
};
/** One of each action, as a person can be asked about it. */
const each: Proposal[] = [
  refund,
  { ...credit, amountCents: LONG },
  { ...refund, action: "replacement", amountCents: null },
  { ...refund, action: "return_label", amountCents: null },
  { ...refund, action: "cancel_order", lines: [] },
  { ...refund, action: "reply_only", lines: [], amountCents: null },
];

const own = (maxCents: number) => ({ maxCents, alwaysAsk: false });
const set: Limits = {
  ...defaultLimits,
  refund: own(1250),
  store_credit: { maxCents: LONG, alwaysAsk: true },
  replacement: own(400_000),
  volume: { customerActions90d: 5, workspaceDailyCents: 1_000_000 },
};
const save =
  (values: object, version = 1) =>
  async (tx: Tx) => {
    await tx
      .insert(limits)
      .values({ workspaceId, version, values, author: "o" });
  };
const day = (workspaceDailyCents: number) =>
  save({ volume: { customerActions90d: 5, workspaceDailyCents } });
/** Something the shop did on an order, a moment ago. */
const did =
  (
    orderId: string,
    kind: "refund" | "store_credit",
    amountCents: number,
    id = `old_${kind}`,
  ) =>
  async (tx: Tx) => {
    await tx
      .insert(shopActions)
      .values({ workspaceId, id, orderId, kind, amountCents, lines: [] });
  };
const refunded = (refundedCents: number) => async (tx: Tx) => {
  await tx.update(shopOrders).set({ refundedCents });
};
const cheaper = async (tx: Tx) => {
  await tx
    .update(shopProducts)
    .set({ priceCents: 3500 })
    .where(eq(shopProducts.id, "stove"));
};
const disagreed = async (tx: Tx) => {
  const signals: CrewSignals = {
    steering: null,
    unread: false,
    blocking: [],
    form: null,
    open: [],
    answers: [],
    checker: "It was worn.",
  };
  await tx.insert(caseEvents).values({
    workspaceId,
    caseId: "case1",
    seq: 1,
    kind: "outcome",
    data: { signals },
  });
};
/** By name: a draft, and what was so before it. */
const drafts: Record<string, [Proposal, ...((tx: Tx) => Promise<void>)[]]> = {
  "above the limit": [refund, save(set)],
  "a full day": [stove, did("o2", "refund", LONG)],
  "a day of nothing": [stove, day(0)],
  "a checker who disagrees": [stove, disagreed],
  "credit before": [stove, did("o1", "store_credit", 800)],
  "refunded before": [stove, refunded(500)],
  "a price difference": [credit, cheaper, did("o1", "store_credit", 300)],
  "another amount": [{ ...stove, amountCents: 3850 }],
};
/** What the gate says of one, and what a person is then asked. */
async function judged(currency: Currency, name: string) {
  const [p, ...before] = drafts[name];
  const ws = await shopIn(currency);
  return withWorkspace(ws, async (tx) => {
    for (const make of before) await make(tx);
    const { id } = await saveProposal(tx, "case1", p, "crew");
    const verdict = await gate(tx, "case1", id, new Date());
    return questionFor({ ...p, id }, verdict, [], currency).found;
  });
}

/** What staff did to the order in between, in words. */
async function changes(currency: Currency) {
  const ws = await shopIn(currency);
  return withWorkspace(ws, async (tx) => {
    const before = await factsOf(tx, "case1", 10001);
    await refunded(LONG)(tx);
    await did("o1", "store_credit", LONG)(tx);
    const after = await factsOf(tx, "case1", 10001);
    return [
      ...(await changedSince(tx, "case1", before, 10001)),
      ...(await changedSince(
        tx,
        "case1",
        { ...after, refundedCents: LONG + 500, storeCreditCents: LONG + 800 },
        10001,
      )),
    ];
  });
}

/** The words of a page, and in brackets what its fields hold. */
async function words(page: ReactNode) {
  const html = await renderToReadableStream(
    createElement(Desk, {} as { children: ReactNode }, page),
  );
  await html.allReady;
  return (
    (await new Response(html).text())
      .replace(/<!--.*?-->/g, "")
      .replace(/<input[^>]*? value="([^"]*)"[^>]*>/g, " [$1] ")
      .replace(/<[^>]*>/g, " ")
      .replaceAll("&#x27;", "'")
      .replaceAll("&quot;", '"')
      // The orders are always as old, whenever the tests run.
      .replace(/\d{1,2} [A-Z][a-z]{2} \d{4}/g, "DAY")
      .replace(/\s+/g, " ")
      .trim()
  );
}
async function signedIn(ws: string, role: Role = "approver") {
  const one = await person(ws, role);
  asking = await signIn(one.email);
  return { userId: one.userId, workspaceId: ws, role };
}
const props = <P>(params: P) => ({
  params: Promise.resolve(params),
  searchParams: Promise.resolve({}),
});

/** The screens that show an amount, for an ask about a draft and for one without. */
async function screens(currency: Currency) {
  const ws = await shopIn(currency);
  const member = await signedIn(ws);
  const inShop = <T>(work: (tx: Tx) => Promise<T>) => withWorkspace(ws, work);
  await inShop(refunded(500));
  await inShop(did("o1", "store_credit", 800));
  const asked = (proposalId: string | null) =>
    inShop((tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId,
        rule: "over_limit",
        question: "Go ahead?",
        found: [],
        wouldDo: "",
      }),
    );
  const { id: blank } = await asked(null);
  const { orders } =
    (await inShop((tx) => askDetail(tx, blank, true))) ?? expect.fail();
  const form = (filled: object, of = orders) =>
    createElement(FinishForm, {
      ids: "f",
      filled: { ...notFilled, order: 10001, reply: "Hello.", ...filled },
      onFill: () => {},
      orders: of,
      noOrder: null,
      viaApi: false,
      tried: true,
      currency,
    });
  const tooMuch = { quantities: { "o1-stove": 1 }, amount: "99999999.99" };
  const draft = await inShop((tx) =>
    saveProposal(tx, "case1", refund, "agent"),
  );
  const { id } = await asked(draft.id);
  await inShop((tx) =>
    tx.insert(executions).values({
      workspaceId,
      id: "exe_1",
      proposalId: draft.id,
      state: "done",
    }),
  );
  return {
    ask: await words(await AskPage(props({ id }))),
    cases: await words(await CasesPage(props({}))),
    order: await words(await OrderPage(props({ number: "10001" }))),
    refunding: await words(form({ action: "refund", ...tooMuch })),
    crediting: await words(form({ action: "store_credit", amount: "1300000" })),
    cancelling: await words(
      form(
        { action: "cancel_order" },
        orders.map((o) => ({ ...o, status: "processing" })),
      ),
    ),
    problems: (["refund", "store_credit"] as const).map(
      (action) =>
        read(
          {
            ...notFilled,
            action,
            order: 10001,
            quantities: { "o1-stove": 1 },
            amount: "2000000",
          },
          orders,
          currency,
        ).problems.amount,
    ),
    story: (await inShop((tx) => story(tx, "case1", member)))?.entries.map(
      (e) => e.text,
    ),
  };
}

/** The page of the limits: for an admin, and for someone who only reads it. */
async function limitsPages(currency: Currency) {
  const ws = await shopIn(currency);
  const page = async () => words(await LimitsPage());
  const both = async () => {
    await signedIn(ws, "admin");
    const admin = await page();
    await signedIn(ws);
    return [admin, await page()];
  };
  const first = await both();
  await withWorkspace(ws, save(set));
  await withWorkspace(ws, save({ ...set, refund: own(LONG) }, 2));
  return { first, later: await both() };
}

/** Everything the server says with an amount in it, without a page around it. */
async function sentences(currency: Currency) {
  const ws = await shopIn(currency);
  const { limits: start } = await withWorkspace(ws, newestBook);
  await withWorkspace(ws, save(set));
  const book = await withWorkspace(ws, newestBook);
  return {
    start,
    saved: book.limits,
    gate: Object.fromEntries(
      await Promise.all(
        Object.keys(drafts).map(async (name) => [
          name,
          await judged(currency, name),
        ]),
      ),
    ),
    questions: each.map((p) => {
      const q = questionFor(
        { ...p, id: "pro_1" },
        { result: "act" },
        [],
        currency,
      );
      return [q.question, q.wouldDo];
    }),
    mails: each.map(
      (p) =>
        askMail(
          { id: "ask_1", rule: "over_limit" },
          { action: p.action, amountCents: p.amountCents, currency },
          "first",
        ).subject,
    ),
    changes: await changes(currency),
    limitChanges: limitChanges(defaultLimits, set, currency),
    rows: each.map((p) => [proposed(p, currency), done(p, currency)]),
    drafted: crewRows(book)("model_turn", {
      role: "resolver",
      content: [{ type: "text", text: JSON.stringify(refund) }],
    }),
  };
}

describe("a shop of dollars reads as it always did", () => {
  test("the book, the gate, the questions, the mails and the rows of a case", async () => {
    expect(await sentences("USD")).toMatchInlineSnapshot(`
      {
        "changes": [
          "$1234567.50 more was refunded.",
          "$1234567.50 in store credit was given.",
          "The refunded total went from $1234572.50 to $1234567.50.",
          "The store credit went from $1234575.50 to $1234567.50.",
        ],
        "drafted": {
          "text": "Drafted a refund of $1,234,567.50 under 4.1",
        },
        "gate": {
          "a checker who disagrees": [
            "The checker says: It was worn.",
            "Drafted: a refund of $39.00, with the reply “Your refund is on its way.”",
            "The checker still disagrees.",
          ],
          "a day of nothing": [
            "The shop's total for a day is $0, so a person decides.",
          ],
          "a full day": [
            "$1234567.50 has already gone out today, past the $500.00 a day the shop expects.",
          ],
          "a price difference": [
            "The price difference on this order comes to $8.00, $3.00 in store credit was already given, and the draft gives $8.00.",
          ],
          "above the limit": [
            "$1234567.50 is above the $12.50 limit for refunds.",
          ],
          "another amount": [
            "The items cost $39.00, and the draft refunds $38.50.",
          ],
          "credit before": [
            "This order already had $8.00 in store credit, so a person decides what is still due.",
          ],
          "refunded before": [
            "$5.00 was already refunded on this order, for items that cost $0.00, so a person decides what is still due.",
          ],
        },
        "limitChanges": [
          "Refund: $100 to $12.50",
          "Store credit: $30 to $1,234,567.50",
          "Store credit: always ask",
          "Replacement: $150 to $4,000",
          "Actions for one customer in 90 days: 3 to 5",
          "Total for one day: $500 to $10,000",
        ],
        "mails": [
          "A case is waiting for you: refund of $1,234,567.50",
          "A case is waiting for you: $1,234,567.50 in store credit",
          "A case is waiting for you: replacement",
          "A case is waiting for you: return label",
          "A case is waiting for you: cancelling the order and refunding $1,234,567.50",
          "A case is waiting for you: reply",
        ],
        "questions": [
          [
            "Refund $1234567.50 on order 10001?",
            "Refund $1234567.50 on order 10001, and reply: "Your refund is on its way."",
          ],
          [
            "Give $1234567.50 in store credit?",
            "Give $1234567.50 in store credit, and reply: "Your refund is on its way."",
          ],
          [
            "Send a replacement for order 10001?",
            "Send a replacement for order 10001, and reply: "Your refund is on its way."",
          ],
          [
            "Send a return label for order 10001?",
            "Send a return label for order 10001, and reply: "Your refund is on its way."",
          ],
          [
            "Cancel order 10001 and refund $1234567.50?",
            "Cancel order 10001 and refund $1234567.50, and reply: "Your refund is on its way."",
          ],
          [
            "Reply without changing anything?",
            "Reply without changing anything, and reply: "Your refund is on its way."",
          ],
        ],
        "rows": [
          [
            "a refund of $1,234,567.50 under 4.1",
            "Refunded $1,234,567.50",
          ],
          [
            "$1,234,567.50 in store credit under 7.1",
            "Gave $1,234,567.50 in store credit",
          ],
          [
            "a replacement for order 10001 under 4.1",
            "Sent a replacement for order 10001",
          ],
          [
            "a return label for order 10001 under 4.1",
            "Sent a return label for order 10001",
          ],
          [
            "cancelling order 10001 with a refund of $1,234,567.50 under 4.1",
            "Cancelled order 10001 and refunded $1,234,567.50",
          ],
          [
            "a reply without changing anything under 4.1",
            "Replied without changing anything",
          ],
        ],
        "saved": "Above these amounts a person decides:
      - Refund: $12.50
      - Store credit: $1234567.50
      - Replacement: $4000, counting the price paid for the items sent again
      - Cancelling an order: $200
      Whatever the amount, a person sees every store credit.

      An amount equal to the limit is fine. Only the limit for the action itself counts: a cancellation has the cancelling limit and not the refund limit, and a return label has none, even when a refund follows later. The shop's system checks every amount, so a limit is never a gap in the policy.

      7.2 is for credit or compensation that no other clause deals with, such as for a parcel that came late. What another clause refuses, such as a price claim after its 14 days, stays refused and is not a case for 7.2.",
        "start": "Above these amounts a person decides:
      - Refund: $100
      - Store credit: $30
      - Replacement: $150, counting the price paid for the items sent again
      - Cancelling an order: $200

      An amount equal to the limit is fine. Only the limit for the action itself counts: a cancellation has the cancelling limit and not the refund limit, and a return label has none, even when a refund follows later. The shop's system checks every amount, so a limit is never a gap in the policy.

      7.2 is for credit or compensation that no other clause deals with, such as for a parcel that came late. What another clause refuses, such as a price claim after its 14 days, stays refused and is not a case for 7.2.",
      }
    `);
  });

  test("the screens", async () => {
    expect(await screens("USD")).toMatchInlineSnapshot(`
      {
        "ask": "All asks Asks 1 waiting Go ahead? c1 just now Checked just now. Run a sample case Go ahead? c1 · order 10001 · waiting just now Why I stopped What I found Ordered DAY, reported DAY Due DAY, delivered DAY Read their message Help Please help. What I’d do Refund $1,234,567.50 to the card ending 4242 Reply: “Your refund is on its way.” 4.1 If an item arrived damaged or faulty, or is not what was ordered, refund its full price or send a replacement, whichever the customer prefers. If they do not say, refund it. The item does not come back. Approve refund of $1,234,567.50 Change Decline Take over Press Ctrl+Enter or ⌘+Enter to approve.",
        "cancelling": "Action Refund Store credit Replacement Return label (nothing to send back) Cancel the order Reply only Order Choose an order 10001 · DAY · Being packed $1,234,645.50 paid, $5.00 refunded before, $8.00 in store credit before Amount $1,234,640.50, all that is left on the order Reply Hello.",
        "cases": "Cases All Waiting Working In doubt Closed Taken over Case State Amount Model cost Started c1 Help Waiting $1,234,567.50 $0.00 DAY",
        "crediting": "Action Refund Store credit Replacement Return label Cancel the order (nothing left to cancel) Reply only Order Choose an order 10001 · DAY · Delivered $1,234,645.50 paid, $5.00 refunded before, $8.00 in store credit before Amount $ [1300000] At most $1,234,645.50 can be given, which is what the order cost. Reply Hello.",
        "order": "All orders Order 10001 Delivered Ordered DAY Courier Northline Due DAY Delivered DAY Item Each Quantity Price hat hat $1,234,567.50 1 $1,234,567.50 stove stove $39.00 2 $78.00 Total $1,234,645.50 Refunded $5.00 Store credit $8.00 Customer c1 c1@example.com Paid with Card ending 4242",
        "problems": [
          "At most $1,234,640.50 is left to refund.",
          "At most $1,234,645.50 can be given, which is what the order cost.",
        ],
        "refunding": "Action Refund Store credit Replacement Return label Cancel the order (nothing left to cancel) Reply only Order Choose an order 10001 · DAY · Delivered $1,234,645.50 paid, $5.00 refunded before, $8.00 in store credit before Items hat $1,234,567.50 each, 1 of 1 left 0 1 stove $39.00 each, 2 of 2 left 0 1 2 Amount $ [99999999.99] Use an amount like 42.00. Reply Hello.",
        "story": [
          "Asked: over the shop's limit",
          "Proposed a refund of $1,234,567.50 under 4.1",
          "Asked: over the shop's limit",
          "Refunded $1,234,567.50",
        ],
      }
    `);
  });

  test("the page of the limits", async () => {
    expect(await limitsPages("USD")).toMatchInlineSnapshot(`
      {
        "first": [
          "Limits What Shepley may do alone. Above these amounts, a person decides. A saved answer never lifts a limit. Refund $ [100] Always ask Store credit $ [30] Always ask Replacement Counts what was paid for the items $ [150] Always ask Cancelling an order $ [200] Always ask Return labels Always ask When a lot has gone out Once this much has, a person decides, whatever the amount. Return labels still go out, unless Always ask is on for them. One customer [3] actions in 90 days The whole shop Counts money. Replacements and return labels add nothing to it. $ [500] in a day Change a limit to see what it would have meant. Only the amounts and Always ask are counted here. Save limits Earlier versions None yet. These are the limits every shop starts with.",
          "Limits What Shepley may do alone. Above these amounts, a person decides. A saved answer never lifts a limit. Only an admin can change limits. Refund Up to $100 Store credit Up to $30 Replacement Up to $150 Cancelling an order Up to $200 Return labels Allowed One customer in 90 days 3 actions The whole shop in a day Counts money. Replacements and return labels add nothing to it. $500 Earlier versions None yet. These are the limits every shop starts with.",
        ],
        "later": [
          "Limits What Shepley may do alone. Above these amounts, a person decides. A saved answer never lifts a limit. Refund $ [1,234,567.50] Always ask Store credit $ [1,234,567.50] Always ask Replacement Counts what was paid for the items $ [4,000] Always ask Cancelling an order $ [200] Always ask Return labels Always ask When a lot has gone out Once this much has, a person decides, whatever the amount. Return labels still go out, unless Always ask is on for them. One customer [5] actions in 90 days The whole shop Counts money. Replacements and return labels add nothing to it. $ [10,000] in a day Fix Refund and Store credit to see what this would have meant. Only the amounts and Always ask are counted here. Save limits Earlier versions Version 2, in use Refund: $12.50 to $1,234,567.50 Someone, DAY Version 1 Refund: $100 to $12.50 Store credit: $30 to $1,234,567.50 Store credit: always ask Replacement: $150 to $4,000 Actions for one customer in 90 days: 3 to 5 Total for one day: $500 to $10,000 Someone, DAY",
          "Limits What Shepley may do alone. Above these amounts, a person decides. A saved answer never lifts a limit. Only an admin can change limits. Refund Up to $1,234,567.50 Store credit Always ask Replacement Up to $4,000 Cancelling an order Up to $200 Return labels Allowed One customer in 90 days 5 actions The whole shop in a day Counts money. Replacements and return labels add nothing to it. $10,000 Earlier versions Version 2, in use Refund: $12.50 to $1,234,567.50 Someone, DAY Version 1 Refund: $100 to $12.50 Store credit: $30 to $1,234,567.50 Store credit: always ask Replacement: $150 to $4,000 Actions for one customer in 90 days: 3 to 5 Total for one day: $500 to $10,000 Someone, DAY",
        ],
      }
    `);
  });
});

/** A text of a shop of dollars as the same shop says it in rupees. */
const inRupees = <T>(said: T): T =>
  JSON.parse(
    JSON.stringify(said)
      // Also in a field, where the sign stands before it.
      .replace(/\$( \[)?(\d),(\d)(\d\d),(?=\d{3})/g, "₹$1$2$3,$4,")
      .replaceAll("$", "₹"),
  );

describe("a shop of rupees reads the same in rupees", () => {
  test("the book, the gate, the questions, the mails and the rows of a case", async () => {
    const said = await sentences("INR");
    expect(JSON.stringify(said)).not.toContain("$");
    expect(said).toEqual(inRupees(await sentences("USD")));
    expect(said).toMatchObject({
      gate: {
        "above the limit": [
          "₹1234567.50 is above the ₹12.50 limit for refunds.",
        ],
        "a day of nothing": [
          "The shop's total for a day is ₹0, so a person decides.",
        ],
      },
      drafted: { text: "Drafted a refund of ₹12,34,567.50 under 4.1" },
    });
    expect(said.saved).toContain("\n- Store credit: ₹1234567.50\n");
  });

  test("the screens, but for what the models cost", async () => {
    const { ask, cases, ...said } = await screens("INR");
    const { ask: _, cases: __, ...inDollars } = await screens("USD");
    expect(JSON.stringify(said)).not.toContain("$");
    expect(said).toEqual(inRupees(inDollars));
    expect(ask).not.toContain("$");
    expect(ask).toContain("Refund ₹12,34,567.50 to the card ending 4242");
    expect(ask).toContain("Approve refund of ₹12,34,567.50");
    expect(cases).toContain("Waiting ₹12,34,567.50 $0.00 DAY");
  });

  test("the limits: nobody is shown an amount before the shop has set its own", async () => {
    const said = await limitsPages("INR");
    expect(JSON.stringify(said)).not.toContain("$");
    const [admin, reader] = said.first;
    expect(admin).not.toMatch(/₹ \[[^\]]/);
    expect(admin.match(/₹ \[\]/g)).toHaveLength(5);
    expect(admin).toContain("One customer [3] actions in 90 days");
    expect(admin).toContain(
      "Set every amount to see what it would have meant.",
    );
    expect(admin).toMatch(/Earlier versions None yet\.$/);
    expect(reader).not.toContain("₹");
    expect(reader.match(/Not set yet\./g)).toHaveLength(5);
    expect(reader).toContain("Return labels Allowed");
    expect(reader).toContain("One customer in 90 days 3 actions");
    expect(reader).toMatch(/Earlier versions None yet\.$/);
    // Once it has, it reads like any other, but for what came before that.
    const first = /(Version 1 ).*?( Someone, DAY)$/;
    const { later } = await limitsPages("USD");
    expect(said.later).toEqual(
      inRupees(later).map((t) =>
        t.replace(first, "$1Set for the first time.$2"),
      ),
    );
  });
});

test("what leaves the app names the currency beside the amounts", async () => {
  const ws = await shopIn("INR");
  const inShop = <T>(work: (tx: Tx) => Promise<T>) => withWorkspace(ws, work);
  await inShop(async (tx) => {
    const { id } = await saveProposal(tx, "case1", refund, "crew");
    const verdict = await gate(tx, "case1", id, new Date());
    const q = questionFor({ ...refund, id }, verdict, [], "INR");
    await openAsk(tx, { caseId: "case1", ...q });
    await tx.update(cases).set({ idempotencyKey: "k1" });
    await did("o1", "refund", LONG)(tx);
  });
  await owner.query(
    "update shop_actions set case_id = 'case1' where workspace_id = $1",
    [ws],
  );
  const parts: string[] = [];
  const member = await signedIn(ws, "admin");
  for await (const part of exportOf(member, new Date())) parts.push(part);
  const file = parts.join("");
  expect(JSON.parse(file).currency).toBe("INR");
  expect(file).toContain("Refund ₹1234567.50 on order 10001?");
  expect(file).not.toContain("$");
  expect(await inShop((tx) => apiCase(tx, "case1"))).toMatchObject({
    action: { type: "refund", amountCents: LONG, currency: "INR" },
    question: { text: "Refund ₹1234567.50 on order 10001?" },
  });
});

describe("whose currency it is", () => {
  const currencyIn = (ws: string) => withWorkspace(ws, currencyOf);

  test("the store's, and dollars in a sample shop and before a store is connected", async () => {
    const [sample, fresh, dollars, rupees] = await Promise.all(
      Array.from({ length: 4 }, bareWorkspace),
    );
    await sells(fresh, null);
    await sells(dollars, "USD");
    await sells(rupees, "INR");
    expect(await currencyIn(sample)).toBe("USD");
    expect(await currencyIn(fresh)).toBe("USD");
    expect(await currencyIn(dollars)).toBe("USD");
    expect(await currencyIn(rupees)).toBe("INR");
  });

  /** The limits every shop starts with, but for refunds, as a browser sends them. */
  const refundsUpTo = (maxCents: number) => ({
    ...defaultLimits,
    refund: own(maxCents),
  });
  const versions = async (ws: string) =>
    (
      await owner.query(
        "select version from limits where workspace_id = $1 order by version",
        [ws],
      )
    ).rows.map((r) => r.version);
  const unread = {
    problem: "That could not be read. Reload the page and try again.",
  };

  test("the bounds of a save are the workspace's, whatever the browser says of it", async () => {
    const [dollars, rupees] = [await bareWorkspace(), await bareWorkspace()];
    await sells(dollars, "USD");
    await sells(rupees, "INR");
    for (const [ws, most] of [
      [dollars, 1_000_000],
      [rupees, 100_000_000],
    ] as const) {
      await signedIn(ws, "admin");
      const above = { ...refundsUpTo(most + 1), currency: "INR" };
      expect(await saveLimitsAction(ws, above, 0)).toEqual(unread);
      expect(await previewLimitsAction(ws, above)).toBeNull();
      expect(await versions(ws)).toEqual([]);
      const at = { ...refundsUpTo(most), currency: "USD" };
      expect(await previewLimitsAction(ws, at)).toEqual({
        of: 0,
        more: 0,
        fewer: 0,
      });
      expect(await saveLimitsAction(ws, at, 0)).toBe("ok");
      expect(await versions(ws)).toEqual([1]);
    }
  });

  test("no amount without a currency: a store sets its limits once it is connected", async () => {
    const ws = await bareWorkspace();
    await sells(ws, null);
    await signedIn(ws, "admin");
    const first = "Connect Shopify first. Limits are in your store's currency.";
    const page = async () => words(await LimitsPage());
    const admin = await page();
    expect(admin).toContain(first);
    expect(admin).not.toMatch(/[$₹[]|Save limits|Earlier versions/);
    expect(await saveLimitsAction(ws, refundsUpTo(5000), 0)).toEqual({
      problem: first,
    });
    expect(await previewLimitsAction(ws, refundsUpTo(5000))).toBeNull();
    expect(await versions(ws)).toEqual([]);
    await signedIn(ws, "viewer");
    const reader = await page();
    expect(reader).toContain(first);
    expect(reader).not.toMatch(/[$₹[]|Earlier versions/);
  });

  test("an amount that no order can have is refused, in words", async () => {
    // The sample shop: in a store nobody can choose a refund here yet.
    const ws = await shopIn("USD");
    const member = await signedIn(ws);
    const { id } = await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: null,
        rule: "broken",
        question: "What should happen?",
        found: [],
        wouldDo: "",
      }),
    );
    const facts = await withWorkspace(ws, (tx) => factsOf(tx, "case1", 10001));
    // More than the column of an amount holds.
    const proposal = { ...refund, clauses: [], amountCents: 9_999_999_999 };
    expect(
      await withWorkspace(ws, (tx) =>
        decide(tx, member, id, {
          choice: "change",
          proposal,
          seenHash: "",
          facts,
        }),
      ),
    ).toMatchObject({ ok: false, why: "refused" });
  });
});
