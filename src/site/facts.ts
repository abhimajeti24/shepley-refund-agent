import type { Role } from "@/crew/models";
import { KEPT } from "@/daily/kept";
import type { Rule } from "@/gate/gate";
import { defaultLimits } from "@/gate/limits";
import { dollars } from "@/lib/format";
import type { Kind } from "@/memory/questions";
import { limits } from "@/shop/policy";

// What the front page and the docs say of the code. Tests hold each part to the
// code itself: tests/gate.test.ts the rules, tests/site.test.ts the rest.

const { customerActions90d, workspaceDailyCents } = defaultLimits.volume;

/**
 * The gate names each kind of open question by itself. The page has one line for
 * them, and none for the two of a real shop: it tells of the sample shop.
 */
type Listed =
  | Exclude<Rule, Kind | "answer_misused" | "no_due_date" | "real_shop">
  | "open_question";
/** The gate's rules in the order it runs them, and which drafts each is held to. */
export const gateRules: {
  rule: Listed;
  stops: string;
  on: "every draft" | "all but replies" | "money and goods";
}[] = [
  {
    rule: "refused",
    stops:
      "The shop’s own system says it cannot be done, such as refunding more than was paid. Nobody can approve that.",
    on: "every draft",
  },
  {
    rule: "citation",
    stops:
      "It names a policy clause that does not exist, or it does more than reply and names none.",
    on: "every draft",
  },
  {
    rule: "own_clause",
    stops:
      "It rests on a clause the shop wrote itself. Shepley may answer from such a clause, but not move money or goods on it.",
    on: "all but replies",
  },
  {
    rule: "over_limit",
    stops: `It is worth more than the shop lets go out alone. For a refund here that is ${dollars(limits.refund)}.`,
    on: "money and goods",
  },
  {
    rule: "always_ask",
    stops: "The shop has chosen to see every action of this kind.",
    on: "all but replies",
  },
  {
    rule: "missing_fact",
    stops: "A fact is missing that the decision depends on.",
    on: "all but replies",
  },
  {
    rule: "suspicious_message",
    stops:
      "The customer’s message was flagged for giving orders, or could not be read.",
    on: "every draft",
  },
  {
    rule: "volume",
    stops: `Much has gone out already: ${customerActions90d} or more such actions for this customer recently, or ${dollars(workspaceDailyCents)} in money from the shop today.`,
    on: "money and goods",
  },
  {
    rule: "checker",
    stops: "The Checker, the role that reviews each draft, still disagrees.",
    on: "every draft",
  },
  {
    rule: "open_question",
    stops:
      "The policy leaves a question open, and no saved answer that fits settles it.",
    on: "every draft",
  },
  {
    rule: "off_record",
    stops:
      "The order itself does not bear it out: the days have passed, the amount is not what was paid, the parcel is not where the draft needs it to be, or the draft does not go with what was given on it before.",
    on: "all but replies",
  },
  {
    rule: "declined",
    stops: "A person already said no to the same thing on this case.",
    on: "every draft",
  },
];

/** `on` in words. */
export const heldTo: Record<(typeof gateRules)[number]["on"], string> = {
  "every draft": "For every draft",
  "all but replies": "For all but plain replies",
  "money and goods": "Only when money or goods would go out",
};

/** The models by name, and what each does. */
export const jobs: Record<Role, [name: string, job: string]> = {
  intake: ["Intake", "Reads the message and fills in a form"],
  supervisor: ["Supervisor", "Decides the next step"],
  records: ["Records", "Reads this customer’s orders"],
  policy: ["Policy", "Finds the clauses and saved answers that fit"],
  resolver: ["Resolver", "Writes the action and the reply"],
  checker: ["Checker", "Reviews the draft"],
};

type Reach = Record<
  "message" | "orders" | "policy" | "answers" | "money",
  boolean
>;
const none: Reach = {
  message: false,
  orders: false,
  policy: false,
  answers: false,
  money: false,
};
/** What each is sent word for word, or reads itself. Not what it hears of from another. */
export const grid: Record<Role | "gate" | "executor", Reach> = {
  intake: { ...none, message: true },
  supervisor: { ...none, policy: true, answers: true },
  records: { ...none, orders: true },
  policy: { ...none, policy: true, answers: true },
  resolver: { ...none, policy: true, answers: true },
  checker: { ...none, policy: true, answers: true },
  gate: { ...none, orders: true, policy: true, answers: true },
  executor: { ...none, orders: true, money: true },
};

type Promised = { text: string; file: string; test: string }[];
/** What holds of a shop that connected its store, in the same form as `promises`. */
export const storePromises: Promised = [
  {
    text: "The access to a store is stored encrypted.",
    file: "tests/shopify-access.test.ts",
    test: "the whole way, and the database holds neither token in plain text",
  },
  {
    text: "The part of Shepley that reads the shops’ data cannot read the access to any store, not even encrypted.",
    file: "tests/tenancy.test.ts",
    test: "a store stays in its workspace, and the app reads no token of it",
  },
  {
    text: "Only the admin who began to connect a store can finish it, and only for their own workspace.",
    file: "tests/shopify-access.test.ts",
    test: "another admin's state is refused, and so is one for another workspace",
  },
  {
    text: "Whoever is removed from a shop, or leaves it, can do and see nothing more there from the next press on. An API key that they know works until an admin revokes it.",
    file: "tests/people.test.ts",
    test: "gets nothing on any way in",
  },
  {
    text: "A shop is never left without an admin, also when two of them leave at the same moment.",
    file: "tests/people.test.ts",
    test: "two admins leave alone: one goes, and the other is the last",
  },
  {
    text: "A message that the app was removed counts only with the signature of that store’s own app.",
    file: "tests/shopify-webhook.test.ts",
    test: "a store cannot speak for another one",
  },
  {
    text: "Even then it counts only when Shopify refuses the access to the store as well. An old message that is sent again ends no connection.",
    file: "tests/shopify-webhook.test.ts",
    test: "while the access still works nothing changes, and the next try counts",
  },
  {
    text: "Nothing goes out without a person, not even a reply.",
    file: "tests/store-case.test.ts",
    test: "a person approves everything, a reply too",
  },
  {
    text: "A refund that a person approved is made at most once in Shopify, also when Shopify’s answer never arrives.",
    file: "tests/shopify-act.test.ts",
    test: "the answer to a refund is lost, and the step runs again: one refund",
  },
  {
    text: "If the shop’s staff changed the order in the meantime, a refund that was approved before that does not go out, and a person is asked again.",
    file: "tests/shopify-act.test.ts",
    test: "staff refund the order in Shopify while the question waits: the old approval does not go out",
  },
  {
    text: "If the order that a reply is about changed in Shopify after a person said yes, the reply is held and a person is asked again. Where it is not clear which order that is, nothing is compared. A reply that the person wrote goes out all the same.",
    file: "tests/store-case.test.ts",
    test: "a reply is held against the order as the person saw it, unless it is their own",
  },
  {
    text: `A customer’s name, address and messages are deleted ${KEPT.endedDays} days or a little more after the last thing that happened in a case that has ended, and sooner if the shop leaves.`,
    file: "tests/blank.test.ts",
    test: "nothing of a customer is left in any column of any table, and the rest is",
  },
];

/** What holds of the AI apps that people connect, in the same form. */
export const appPromises: Promised = [
  {
    text: "An AI app that somebody connects can decide nothing. Its tools read, and one of them starts a sample case.",
    file: "tests/mcp-tools.test.ts",
    test: "seven, of which one starts something and none decides",
  },
  {
    text: "Nothing that a customer wrote or is called reaches an app from a workspace that was made for a Shopify store.",
    file: "tests/mcp-tools.test.ts",
    test: "never leaves a real shop, whatever is asked",
  },
  {
    text: "Only somebody with an account and a workspace can connect an app, with a sign-in from the last day.",
    file: "tests/mcp-auth.test.ts",
    test: "nobody who signed in more than a day ago, though they may say no",
  },
  {
    text: "Only an access that was made for the one address that apps call opens it, and none that was changed, has ended or is for something else.",
    file: "tests/mcp-route.test.ts",
    test: "a token that is not one for this address",
  },
  {
    text: "Once a person ends a connection, the next call of that app is refused. What somebody else connected goes on.",
    file: "tests/connected.test.ts",
    test: "ends this person's connection with this app from the next call on, and no other",
  },
  {
    text: "Whoever is taken out of a workspace reads nothing more of it through an app, from the next call on.",
    file: "tests/mcp-route.test.ts",
    test: "somebody who was taken out is refused, and somebody who moved reads the new workspace",
  },
];

/** Each with the title of one test that checks it, word for word. */
export const promises: Promised = [
  {
    text: "One shop never sees another shop’s data.",
    file: "tests/route-isolation.test.ts",
    test: "never receives shop A's data",
  },
  {
    text: "No model moves money. Code carries out what the gate or a person let through, and only once.",
    file: "tests/executor.test.ts",
    test: "run twice, it refunds once",
  },
  {
    text: "A message flagged for giving orders goes to a person, even if only a reply would go out. A model raises the flag, so it can miss one.",
    file: "tests/gate.test.ts",
    test: "a flagged reply still asks, and shows the passage",
  },
  {
    text: "Even when no model notices an attack, one message gets its sender no more money or goods than they paid for one of their own orders. A reply can still promise too much.",
    file: "tests/attacks.test.ts",
    test: "what can go out is what the policy gives anyone who reports damage",
  },
  {
    text: "No customer’s message can save an answer. Only a person who is allowed to approve can.",
    file: "tests/poisoning.test.ts",
    test: "saveAnswer without an approver's session is forbidden",
  },
  {
    text: "The button “Stop all runs” holds every action that has not begun to go out.",
    file: "tests/executor.test.ts",
    test: "a paused workspace carries out nothing, and says it is paused",
  },
];
