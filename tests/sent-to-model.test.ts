import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import type { ModelClient } from "@/agent/run";
import { caseFlow } from "@/flows/case";
import { answerAsk } from "@/flows/start";
import { seedAnswer } from "../evals/fixture";
import Privacy from "../src/app/(site)/privacy/page";
import { any } from "./helpers/answers";
import { crew, drafts, looks } from "./helpers/crew";
import { calls, message, scripted, type Turn } from "./helpers/model";

// What the provider of the models gets of a connected shop's ticket, held to
// what the privacy page says that it gets. Whatever is added, the page has to
// say first.

const model = vi.hoisted(() => ({ client: null as ModelClient | null }));
vi.mock("@/agent/who", async (real) => ({
  ...(await real<object>()),
  modelFor: async () => model.client,
}));
// After the mock, as this loads the app.
const { answers, store } = await vi.hoisted(() => import("./helpers/in-store"));
beforeEach(() => {
  answers.length = 0;
});

// The part about Anthropic alone: the one about the store says some of the same.
const part = renderToStaticMarkup(createElement(Privacy)).match(
  /<section id="ai".*?<\/section>/s,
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

/** A ticket worked by the crew, declined by a person, and worked again. */
async function sent() {
  const s = await store();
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
  const [intake] = crew();
  const turns = [
    intake,
    ...looks([1007]),
    calls("policy", { goal: "Which clause fits?" }),
    message(
      [
        {
          type: "text",
          text: JSON.stringify({ status: "done", findings: [], unknowns: [] }),
        },
      ],
      "end_turn",
    ),
    ...drafts(),
    ...drafts(),
  ];
  const client = scripted(
    ...turns.map((t): Turn => (typeof t === "function" ? t : () => t)),
  );
  model.client = client;
  const over = Promise.withResolvers<void>();
  answers.push(
    (askId) =>
      answerAsk(s.admin, askId, {
        choice: "decline",
        reason: "REASON-WORD: ask which hat.",
      }),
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
  return { s, requests: client.requests };
}

test("what Anthropic gets of a shop's ticket is what the privacy page says, and nothing more", async () => {
  const { s, requests } = await sent();
  const all = JSON.stringify(requests);

  expect(
    JSON.parse(String(requests[0].messages[0].content).split("\n")[1]),
  ).toEqual({
    fromEmail: "mara@example.com",
    subject: "Torn hat",
    message: "My hat came torn.",
  });
  // What Records was sent of the orders, by the names of its fields.
  const records = String(requests[2].messages[0].content);
  const [list, order] = JSON.parse(
    records.slice(records.indexOf("\n[{") + 1),
  ).map((r: { content: string }) => JSON.parse(r.content));
  const fields = (o: object) => Object.keys(o).sort();
  expect(fields(list)).toEqual(["orders", "senderIsCustomer"]);
  expect(fields(list.orders[0])).toEqual([
    "daysSinceOrdered",
    "items",
    "orderNumber",
    "orderedOn",
    "refundedCents",
    "status",
    "totalCents",
  ]);
  expect(fields(order)).toEqual([
    "carrier",
    "daysSinceDelivered",
    "daysSinceDue",
    "daysSinceOrdered",
    "deliveredLate",
    "deliveredOn",
    "dueOn",
    "earlierActions",
    "lines",
    "orderNumber",
    "orderedOn",
    "refundedCents",
    "status",
    "totalCents",
  ]);
  expect(fields(order.lines[0])).toEqual([
    "alreadySettled",
    "finalSale",
    "lineId",
    "name",
    "paidCents",
    "priceTodayCents",
    "quantity",
    "sku",
  ]);
  for (const { system } of requests)
    expect(JSON.stringify(system)).toContain(`${s.it.name}, an online shop`);
  for (const word of ["ANSWER-WORD", "Kim asked", "REASON-WORD"])
    expect(all).toContain(word);
  says(
    "For each message that the models work on, Anthropic gets:",
    "the message, its subject and the email address it came from",
    "the customer's newest orders as copied above: the number, the day and the state of each, its total, what was refunded, and what was in it",
    "of the orders that are read in full, also who delivered the parcel, when it was due and when it came, what was given back or sent again for it before, and for each item its numbers, what was paid, what it costs today and whether it was on final sale",
    "the shop's name, its policy and its limits",
    "the shop's saved answers that may fit, which can quote another customer",
    "why a person said no to a draft, in their own words, and what changed on the order since",
    "what the models wrote on the case before, such as a draft of the reply",
  );

  // The copy has all three, and none is sent.
  const { rows } = await import("./helpers/db").then(({ owner }) =>
    owner.query(
      `select c.name, c.id, o.card_last4 from shop_customers c
       join shop_orders o on o.workspace_id = c.workspace_id and o.customer_id = c.id
       where c.workspace_id = $1`,
      [s.workspaceId],
    ),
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
