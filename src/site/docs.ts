import type { ApiCase } from "@/api/cases";
import type { ApiErrorCode, caseStates } from "@/api/facts";
import type { TicketForm } from "@/api/tickets";
import type { Days } from "@/shop/policy";

// What the docs pages say of the code, beside the code's own lists. Types only
// from what reaches the database. tests/docs.test.ts holds each part to the code.

/** The pages in the order they are read. `name` is for the list of them. */
export const docsPages = [
  {
    href: "/docs",
    name: "Start here",
    title: "Start here",
    description: "What Shepley does, and how to try it in five minutes.",
  },
  {
    href: "/docs/decides",
    name: "How it decides",
    title: "How it decides",
    description:
      "Who does what, the rules in their order, and what happens before anything goes out.",
  },
  {
    href: "/docs/limits",
    name: "Limits and policy",
    title: "Limits and policy",
    description: "What a shop can change, what it cannot, and why.",
  },
  {
    href: "/docs/api",
    name: "API",
    title: "API",
    description:
      "Send tickets from your own system, and read what came of them.",
  },
  {
    href: "/docs/mcp",
    name: "AI apps",
    title: "Connect an AI app",
    description:
      "Let an AI app of yours read your workspace, and what it gets to see.",
  },
  {
    href: "/docs/plans",
    name: "Plans",
    title: "Plans",
    description:
      "What the two plans cover, what counts, and what happens when one is used up.",
  },
  {
    href: "/docs/security",
    name: "Security",
    title: "Security",
    description:
      "What Shepley promises about data and money, and the test that checks each promise.",
  },
  {
    href: "/docs/recorded",
    name: "What is real",
    title: "What is real and what is recorded",
    description:
      "Which parts of this site are recorded or made up, and what is only in the repository.",
  },
] as const;
export type DocsPath = (typeof docsPages)[number]["href"];

/** How long an approved action waits before it goes out. */
export const undoSeconds = 5;
/** How long a question waits before people are mailed, and how long after that once more. */
export const mailAfterMinutes = 5;
export const remindAfterHours = 24;
/** How many of these mails one person gets in a day. */
export const mailsADay = 20;
/** How many of them the whole site sends in a day. */
export const siteMailsADay = 70;
/** How long ago a sign-in may be for a change of the settings. */
export const signInHours = 24;
/** What was tried of a connected store, and what never was. README.md, SECURITY.md and docs/ say it in the same words. */
export const triedInStore =
  "Reading orders, one refund and one cancellation were tested on 1 January 2027 against a development store of Shopify, with orders that were paid with Shopify's test payment. A real payment was never refunded.";
/** Who is worked by a model where one can be asked, as src/agent/who.ts decides it. */
export const whoGetsAi =
  "A model works a ticket only in a shop that has connected its store and is on the Team plan.";
/** What holds the models back, as src/agent/cost.ts has it. */
export const aiLimit =
  "What the models cost has a limit each month, one for each shop and one for all shops together. Once one of them is reached, tickets go to the shop’s staff.";
/** How many of a customer's orders are copied, and from how many days Shopify shows them. */
export const copiedOrders = 20;
export const shownDays = 60;
/** The days in which one customer's actions are counted. */
export const volumeDays = 90;
/** From when each day count of the policy counts. */
export const countedFrom: Record<keyof Days, string> = {
  returnDays: "From the delivery.",
  reportDays: "From the order.",
  lostAfterDays: "From the day it was due.",
  priceClaimDays: "From the order.",
};

/**
 * From a customer of every sample shop, about an order of theirs. It stands
 * between single quotes in a shell, so it has none itself.
 */
export const ticketExample: ReturnType<(typeof TicketForm)["parse"]> = {
  from: "priya.n@example.com",
  subject: "Tent arrived torn",
  message: "Order 10482 came with a tear. Can I have a refund? Priya",
};

const id = "case_3f6c1f0e-8a52-4d0b-9c7e-5b1d2a94e6f3";
const both = {
  id,
  subject: ticketExample.subject,
  openedAt: "2026-12-28T09:14:03.120Z",
  url: `https://shepley.example.com/cases/${id}`,
};
/** What became of that ticket. */
export const caseExamples: { waiting: ApiCase; closed: ApiCase } = {
  waiting: {
    id,
    state: "waiting",
    subject: both.subject,
    openedAt: both.openedAt,
    action: null,
    reply: null,
    question: {
      text: "No model is connected here, so this one is yours.",
      askedAt: "2026-12-28T09:14:05.480Z",
    },
    url: both.url,
  },
  closed: {
    id,
    state: "closed",
    subject: both.subject,
    openedAt: both.openedAt,
    action: {
      type: "refund",
      orderNumber: 10482,
      amountCents: 8400,
      currency: "USD",
    },
    reply: "Hi Priya, sorry about the tear. Your $84.00 is on its way back.",
    question: null,
    url: both.url,
  },
};
/** As the API on this site would answer it. */
export const answerAt = (example: ApiCase, origin: string) =>
  JSON.stringify({ ...example, url: `${origin}/cases/${example.id}` }, null, 2);

export const curlTicket = (origin: string) => `curl ${origin}/api/v1/tickets \\
  -H "Authorization: Bearer $SHEPLEY_KEY" \\
  -H "Idempotency-Key: helpdesk-7731" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(ticketExample, null, 2)}'`;
export const curlCase = (
  origin: string,
) => `curl "${origin}/api/v1/cases/$CASE_ID" \\
  -H "Authorization: Bearer $SHEPLEY_KEY"`;

/** When the pages of these apps were read, and they say how each takes an address. */
export const appsReadOn = "1 January 2027";
/** When the owner connected Claude on the live site, the only app so far. README.md, SECURITY.md and docs/ say it too. */
export const claudeTriedOn = "1 January 2027";
export const appPages = {
  claude:
    "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp",
  claudeCode: "https://code.claude.com/docs/en/mcp",
  vsCode:
    "https://code.visualstudio.com/docs/copilot/customization/mcp-servers",
} as const;
/**
 * What `list_questions` gave the official client on this day, in a sample shop on
 * a computer of ours with one sample case waiting. Nothing in it was changed.
 * e2e/connect.spec.ts makes it again.
 */
export const toolExample = {
  madeOn: "1 January 2027",
  tool: "list_questions",
  answer: {
    questions: [
      {
        id: "ask_ec5bdc0e-b75e-47d2-a9df-bd8386d44f71",
        case_id: "case_a36d5608-3ac0-4b46-9f62-6440a10731b5",
        asked_at: "2027-01-01T06:14:42.882Z",
        reason: "the parcel was late",
        proposal: {
          action: "refund",
          order_number: 11201,
          amount: { cents: 9500, currency: "USD", text: "$95.00" },
        },
        link: "http://localhost:3100/asks/ask_ec5bdc0e-b75e-47d2-a9df-bd8386d44f71",
        question: "Refund $95.00 on order 11201?",
        customer: "Maya R.",
      },
    ],
    next: null,
  },
} as const;

/** `final`: nothing changes the case any more. Names out of the code stand in `these`. */
export const states: Record<
  (typeof caseStates)[number],
  { final: boolean; means: string }
> = {
  working: {
    final: false,
    means:
      "Shepley has the case. It is new, or the agents are at work on it, or its action is about to go out, or an admin has stopped all runs.",
  },
  waiting: {
    final: false,
    means:
      "A person has to decide. `question` says what is asked. In a connected store that can also be whether a refund or a cancellation went out, when Shepley cannot tell. Then an answer leads to `closed` or to `taken_over`.",
  },
  executing: {
    final: false,
    means: "Not used at present. Treat it like `working`.",
  },
  in_doubt: {
    final: true,
    means:
      "Only in the sample shop: a case of a connected store is `waiting` instead. The action may or may not have gone through. A person has to look at the order. No reply will come. Somebody has to write to your customer.",
  },
  closed: {
    final: true,
    means:
      "Done. `reply` has the text for your customer. `action` says what was carried out, and is null if there was only a reply. In a connected store it can rest on the word of a person, who said that a refund or a cancellation went out when Shepley could not see it in Shopify.",
  },
  taken_over: {
    final: true,
    means:
      "A person deals with it from here, without Shepley. No reply will come. Somebody has to write to your customer.",
  },
};

/** What to do about each error, after the sentence it comes with. */
export const errorAdvice: Record<ApiErrorCode, string> = {
  bad_request: "The message you get says what is wrong.",
  idempotency_key_missing: "Choose one for each ticket.",
  bad_key:
    'Check the Authorization header. A missing, a wrong and a revoked key get this same answer, but a key revoked while it is over its limit can hear "too many requests" until that minute is over.',
  shop_full: "Every case it has can still be read.",
  plan_full:
    "The message you get has the numbers and the day, and names a larger plan where that would help. The ticket is not kept, so send it again once there is room. Open cases go on, and every case can still be read. Those still open on the first day of the next month take places in it too.",
  not_found:
    "Check the id, and that the key is of the shop the ticket was sent to.",
  not_ready:
    "This can also happen later, when Shopify has ended the access to a connected store. The ticket is not kept, so send it again once an admin is done.",
  key_reused: "Give each new ticket an Idempotency-Key of its own.",
  too_large: "Shorten the message.",
  too_many_requests: "That header is a number of seconds.",
  internal: "Keep the same Idempotency-Key.",
};
