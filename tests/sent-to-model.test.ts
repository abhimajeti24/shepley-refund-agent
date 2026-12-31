import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import type { ModelClient } from "@/agent/run";
import type { Role } from "@/crew/models";
import { promptsFor, supervisorTools } from "@/crew/prompts";
import { shopActions } from "@/db/schema";
import { caseFlow } from "@/flows/case";
import { answerAsk } from "@/flows/start";
import { bookOf } from "@/shop/book";
import { seedAnswer } from "../evals/fixture";
import Privacy from "../src/app/(site)/privacy/page";
import { any } from "./helpers/answers";
import { drafts } from "./helpers/crew";
import { owner } from "./helpers/db";
import { calls, message, scripted } from "./helpers/model";
import { amount, orderAtShopify } from "./helpers/shopify";

// What the provider of the models gets of a connected shop's ticket, held to
// what the privacy page says that it gets. Every request that the one case below
// makes is compared, by our words in it and the names of its fields. When one is
// added here, look whether the page names it, and say it there first.
// It does not see: a field that is only there in a state this case never
// reaches, more data inside a value that is there already, the text of a read
// that found nothing, and what `metered` or `modelFor` would add, as the
// scripted model stands in for both. Look at the page yourself when one of these
// changes.

const model = vi.hoisted(() => ({ client: null as ModelClient | null }));
vi.mock("@/agent/who", async (real) => ({
  ...(await real<object>()),
  modelFor: async () => model.client,
}));
// After the mock, as this loads the app.
const { answers, byStaff, refundHat, store } = await vi.hoisted(
  () => import("./helpers/in-store"),
);
beforeEach(() => {
  answers.length = 0;
});

// The part about Anthropic alone: the one about the store says some of the same.
const part = renderToStaticMarkup(createElement(Privacy)).match(
  /<section id="ai".*?<\/section>/,
);
const privacy = String(part?.[0])
  .replace(/<\/?(a|span)\b[^>]*>/g, "")
  .replace(/<[^>]*>/g, " ")
  .replaceAll("&#x27;", "'")
  .replaceAll("\u2019", "'")
  .replace(/\s+/g, " ");
const says = (...all: string[]) => {
  for (const said of all) expect(privacy).toContain(said);
};

type Request = ReturnType<typeof scripted>["requests"][number];

/** What a role answers, as JSON. */
const answered = (value: object) =>
  message([{ type: "text", text: JSON.stringify(value) }], "end_turn");
const report = (sourceId: string, quote: string | null = null) =>
  answered({
    status: "done",
    findings: [{ claim: "Found.", sourceId, quote }],
    unknowns: [{ what: "Whether it was worn.", blocking: false, kind: "fact" }],
  });
const draft = (goal: string) =>
  calls("draft", {
    goal,
    open: { kind: "policy_silent", what: "A gift box?" },
    answers: [],
  });

/**
 * A ticket on which every part of every request is filled in: something of each
 * kind was done for the order, a person answers a question without a draft, the
 * Checker disagrees once, and a person says no after staff changed the order.
 */
async function sent() {
  const s = await store(orderAtShopify());
  byStaff(s.order, "23.33");
  await s.copy();
  for (const [kind, cents, lines] of [
    ["store_credit", 500, []],
    ["return_label", null, []],
    ["replacement", null, [{ lineId: "100701", quantity: 1 }]],
  ] as const)
    await owner.query(
      `insert into shop_actions (workspace_id, id, order_id, kind, amount_cents, lines)
       select workspace_id, 'act_' || $2::text, id, $2, $3, $4 from shop_orders where workspace_id = $1`,
      [s.workspaceId, kind, cents, JSON.stringify(lines)],
    );
  await s.in((tx) =>
    seedAnswer(
      tx,
      {
        kind: "policy_silent",
        question: "Kim asked for a gift box.",
        ruling: "ANSWER-WORD: we have none.",
        actions: ["reply_only"],
        when: any,
      },
      new Date(),
    ),
  );
  const turns = [
    answered({
      intent: "damaged_or_wrong",
      orderNumbers: [1007],
      claims: ["A hat arrived torn."],
      requestedOutcome: "refund",
      steering: { flagged: true, passage: "STEERING-WORD" },
    }),
    calls("records", { goal: "Look.", orderNumbers: [1007, 1, 2, 3, 4, 5] }),
    report("1007"),
    calls("ask_person", {
      reason: "missing_fact",
      question: "Was the hat worn?",
      found: [],
      wouldDo: "Refund it",
    }),
    calls("policy", { goal: "Look." }),
    report("4.1"),
    draft("Refund a hat."),
    answered(refundHat),
    answered({ agree: false, problem: "Which hat?" }),
    draft("Say which hat."),
    answered(refundHat),
    answered({ agree: true, problem: null }),
    ...drafts().map((t) => () => t),
  ];
  const client = scripted(...turns);
  model.client = client;
  const over = Promise.withResolvers<void>();
  const no = (reason: string) => async (askId: string) =>
    expect(
      await answerAsk(s.admin, askId, { choice: "decline", reason }),
    ).toEqual({ ok: true });
  answers.push(
    no("ANSWERED-WORD: it was not worn."),
    async (askId) => {
      byStaff(s.order, "23.33");
      s.order.totalRefundedSet = amount("46.66");
      await no("REASON-WORD: ask which hat.")(askId);
    },
    async () => {
      over.resolve();
      await new Promise(() => {});
    },
  );
  void caseFlow(s.workspaceId, s.caseId).then(
    (end) => over.reject(new Error(`It ended: ${end}`)),
    over.reject,
  );
  await over.promise;
  expect(client.requests).toHaveLength(turns.length);
  const book = await s.in((tx) => bookOf(tx, s.caseId));
  return { s, book, requests: client.requests };
}

/** The names of all fields in it, also in JSON that is a text in it. */
const names = (value: unknown, at = ""): string[] => {
  if (typeof value === "string" && /^[[{]/.test(value))
    return names(JSON.parse(value), `${at}:`);
  if (Array.isArray(value))
    return value.length
      ? value.flatMap((v) => names(v, `${at}[]`))
      : [`${at}[]`];
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([k, v]) =>
      names(v, at && !at.endsWith(":") ? `${at}.${k}` : `${at}${k}`),
    );
  return [at];
};
/** Once each, and none that is only empty in one place and filled in another. */
const once = (all: string[]) =>
  [...new Set(all)]
    .filter(
      (a) =>
        !all.some((b) => /^[.[:]/.test(b.slice(a.length)) && b.startsWith(a)),
    )
    .sort();

/** What our code writes to a role: its words around the JSON, and the names in that. */
function written(requests: Request[]) {
  const words: string[] = [];
  const fields: string[] = [];
  const text = (all: string) => {
    const [, before, json, after] =
      all.match(/^([\s\S]*?\n|)([[{].*)([\s\S]*)$/) ?? [];
    words.push(
      (json ? `${before}JSON${after}` : all).replace(/\d{4}-\d\d-\d\d/, "DAY"),
    );
    if (json) fields.push(...names(JSON.parse(json)));
  };
  for (const { messages } of requests)
    for (const { role, content } of messages) {
      if (role !== "user") continue;
      if (typeof content === "string") text(content);
      else
        for (const block of content) {
          if (block.type !== "tool_result") throw new Error(block.type);
          const { is_error: _, ...rest } = block;
          expect(Object.keys(rest).sort()).toEqual([
            "content",
            "tool_use_id",
            "type",
          ]);
          text(String(block.content));
        }
    }
  return { words: [...new Set(words)], fields: once(fields) };
}

const FORM = ["claims[]", "requestedOutcome"];
const FOUND = [
  "findings[].claim",
  "findings[].quote",
  "findings[].sourceId",
] as const;
const DAY = "Today is DAY.\n\n";

/** Each role's requests: our words, with the names of the fields in the JSON. */
const SENT: Record<Role, { words: string[]; fields: string[] }> = {
  intake: {
    words: ["The ticket, as JSON. The sender wrote all of it:\nJSON"],
    fields: ["fromEmail", "message", "subject"],
  },
  supervisor: {
    words: [
      `${DAY}The form Intake filled in, as JSON:\nJSON`,
      "JSON",
      "A person at the shop answered instead: ANSWERED-WORD: it was not worn.",
      "Order 1007 may have changed since you read it. Read it again before you draft.",
      "The Checker disagreed: Which hat?",
      "A person at the shop answered instead: REASON-WORD: ask which hat.",
      "Since you read order 1007, this changed:\n$23.33 more was refunded.\n1 more of Wool hat was refunded or replaced.",
    ],
    fields: [
      ...FORM,
      ...FOUND,
      "intent",
      "orderNumbers[]",
      "status",
      "steering.flagged",
      "unknowns[].blocking",
      "unknowns[].kind",
      "unknowns[].what",
    ],
  },
  records: {
    words: [
      `${DAY}Goal: Look.\n\nWhat the orders show, as JSON:\nJSON\n\nNot read, because at most 5 orders are read at once: 5.`,
    ],
    fields: [
      "[].input.orderNumber",
      "[].isError",
      "[].read",
      ...[
        "senderIsCustomer",
        // The list, and then an order in full.
        "orders[].daysSinceOrdered",
        "orders[].items[]",
        "orders[].orderNumber",
        "orders[].orderedOn",
        "orders[].refundedCents",
        "orders[].status",
        "orders[].totalCents",
        "carrier",
        "daysSinceDelivered",
        "daysSinceDue",
        "daysSinceOrdered",
        "deliveredLate",
        "deliveredOn",
        "dueOn",
        "earlierActions[].afterMessage",
        "earlierActions[].amountCents",
        "earlierActions[].daysAgo",
        "earlierActions[].items[]",
        "earlierActions[].kind",
        "lines[].alreadySettled",
        "lines[].finalSale",
        "lines[].lineId",
        "lines[].name",
        "lines[].paidCents",
        "lines[].priceTodayCents",
        "lines[].quantity",
        "lines[].sku",
        "orderNumber",
        "orderedOn",
        "refundedCents",
        "status",
        "totalCents",
      ].map((name) => `[].content:${name}`),
    ],
  },
  policy: {
    words: [`${DAY}Goal: Look.\n\nThe case, as JSON:\nJSON`],
    fields: [
      ...FOUND,
      "intent",
      "requestedOutcome",
      "savedAnswers[].id",
      "savedAnswers[].question",
      "savedAnswers[].ruling",
    ],
  },
  resolver: {
    words: ["Refund a hat.", "Say which hat.", "Ask which hat."].map(
      (goal) => `${DAY}Goal: ${goal}\n\nThe case, as JSON:\nJSON`,
    ),
    fields: [...FORM, ...FOUND, "problem"],
  },
  checker: {
    words: [`${DAY}The draft and what it rests on, as JSON:\nJSON`],
    fields: [
      ...FORM,
      ...FOUND,
      "draft.action",
      "draft.amountCents",
      "draft.clauses[]",
      "draft.lines[].lineId",
      "draft.lines[].quantity",
      "draft.orderNumber",
      "draft.reply",
      "open.kind",
      "open.what",
      "personSaid",
    ],
  },
};

test("what Anthropic gets of a shop's ticket is what the privacy page says, and nothing more", async () => {
  const { s, book, requests } = await sent();
  const all = JSON.stringify(requests);

  // Beside the messages a role is sent its prompt, which is made of this alone.
  expect(Object.keys(book).sort()).toEqual([
    "currency",
    "days",
    "limits",
    "limitsVersion",
    "policy",
    "policyVersion",
    "shop",
  ]);
  expect(book.shop).toContain(s.it.name);
  const prompts = Object.entries(promptsFor(book)) as [Role, string][];
  let seen = 0;
  for (const [role, prompt] of prompts) {
    const own = requests.filter(({ system }) => {
      const texts =
        typeof system === "string" ? [system] : system?.map((b) => b.text);
      return texts?.length === 1 && texts[0] === prompt;
    });
    seen += own.length;
    const { words, fields } = SENT[role];
    expect(written(own), role).toEqual({ words, fields: [...fields].sort() });
    // What is the same for every case, beside the messages and the prompt.
    expect(once(own.flatMap((r) => Object.keys(r))), role).toEqual(
      [
        ...["max_tokens", "messages", "model", "output_config", "system"],
        ...(role === "supervisor"
          ? ["cache_control", "tool_choice", "tools"]
          : []),
      ].sort(),
    );
    if (role === "supervisor")
      for (const { tools } of own) expect(tools).toEqual(supervisorTools);
  }
  expect(seen).toBe(requests.length);
  for (const word of ["ANSWER-WORD", "Kim asked", "ANSWERED-WORD"])
    expect(all).toContain(word);
  // Not even these leave the first role.
  expect(all.split("STEERING-WORD")).toHaveLength(1);
  expect([...shopActions.kind.enumValues].sort()).toEqual([
    "cancel_order",
    "refund",
    "replacement",
    "return_label",
    "store_credit",
  ]);
  says(
    "For each message that the models work on, Anthropic gets:",
    "the message, its subject and the email address it came from",
    "whether that address belongs to a customer of the shop, and the customer's newest orders as copied above: the number, the day and the state of each, its total, what was refunded, and what was in it",
    "of the orders that are read in full, also who delivered the parcel, when it was due and when it came, and for each item its numbers, what was paid, what it costs today and whether it was on final sale",
    "what was done for such an order before, how much it was and when: a refund, store credit, a replacement, a return label or a cancellation",
    "the shop's name, its policy and its limits",
    "the shop's saved answers that may fit, which can quote another customer",
    "what a person at the shop answers to a question about the case, and why they say no to a draft, in their own words, and what changed on the order since",
    "what the models wrote on the case before, such as a draft of the reply",
  );

  // The copy has all three, and none is sent.
  const { rows } = await owner.query(
    `select c.name, c.id, o.card_last4 from shop_customers c
       join shop_orders o on o.workspace_id = c.workspace_id and o.customer_id = c.id
       where c.workspace_id = $1`,
    [s.workspaceId],
  );
  expect(rows).toEqual([
    {
      name: "Mara Example",
      id: expect.stringMatching(/./),
      card_last4: "4242",
    },
  ]);
  expect(all).not.toContain("Mara Example");
  expect(all).not.toContain("4242");
  expect(all).not.toMatch(/customerId|Shopify\/Customer|cardLast4/);
  says(
    "The site does not send the customer's name from Shopify, their number at Shopify or the digits of the card. What the message itself says is sent as it stands.",
  );
});
