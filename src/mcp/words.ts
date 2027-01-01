import { z } from "zod";
import {
  askedAbout,
  cameOfIt,
  didntGoOut,
  foundSince,
  stillOpen,
  toKnow,
  turnedUp,
} from "@/app/(app)/cases/[id]/story";
import { MCP } from "@/connect/scopes";
import type { Tx } from "@/db/client";
import { type decisions, proposals } from "@/db/schema";
import { didWhat, money } from "@/lib/format";
import { REVIEW_DAYS, type Stop } from "@/memory/answers";
import type { Sent } from "@/shop/sent";
import type { Currency } from "@/shop/store";

// What may leave a real shop. Whoever connects an AI app sends what it reads to
// the company behind that app, so nothing that a customer wrote or is called goes
// out, nor a text that can quote them. Each text of such an answer has to come from
// here: the type of `ours` takes no other, and a column of the database is none.

/** A text that Shepley made itself: an id, a date, an address of a page, a sentence of its code. */
export const ours = z.string().brand("ours");
type Ours = z.infer<typeof ours>;
// Not exported, or it would let in anything.
const by = (text: string) => text as Ours;

/** An id as our code makes them, which is one word. */
export const ID = /^[\w-]{1,80}$/;
export function idOf(id: string): Ours {
  if (!ID.test(id)) throw new Error("This is no id");
  return by(id);
}
export const iso = (d: Date) => by(d.toISOString());
/** An address of a page, for the person to open. */
export const page = (
  path:
    | "/asks"
    | "/policy"
    | "/limits"
    | `/${"asks" | "cases" | "answers"}/${Ours}`,
) => by(new URL(path, MCP).href);

export const amount = z.object({
  cents: z.number(),
  currency: z.enum(["USD", "INR"]),
  text: ours,
});
export const amountOf = (cents: number | null, currency: Currency) =>
  cents === null ? null : { cents, currency, text: by(money(cents, currency)) };

export const proposal = z.object({
  action: z.enum(proposals.action.enumValues),
  order_number: z.number().nullable(),
  amount: amount.nullable(),
});
type Proposal = z.infer<typeof proposal>;
/** What was proposed, without its reply, its clauses and its items. */
export const proposalOf = (
  p: {
    action: Proposal["action"] | null;
    orderNumber: number | null;
    amountCents: number | null;
  } | null,
  currency: Currency,
): Proposal | null =>
  p?.action
    ? {
        action: p.action,
        // A reply may name any number, also one that only the customer wrote. For
        // all else the shop's own check has found the order.
        order_number: p.action === "reply_only" ? null : p.orderNumber,
        amount: amountOf(p.amountCents, currency),
      }
    : null;

/** Why it was asked. The rule is a text in the database, so only those we know count. */
export const reasonOf = (rule: string): Ours =>
  by(
    Object.hasOwn(askedAbout, rule)
      ? askedAbout[rule]
      : "a reason that only the page of the link tells",
  );
export const askedFor = (rule: string) =>
  by(`Shepley asked a person: ${reasonOf(rule)}.`);

/** What has to be known before anybody pays by hand, as the page of the case says it. */
export const toKnowFirst = async (tx: Tx, caseId: string) =>
  (await toKnow(tx, caseId)).first.map(by);
const READ_FIRST = "Read get_case before anybody pays or sends anything.";
/** What a row of a list says of a case that a person has, or is asked about. */
export const beforePaying = (mayBeOut: boolean) =>
  by(
    mayBeOut
      ? `Money or goods may have gone out already. ${READ_FIRST}`
      : READ_FIRST,
  );
/**
 * What became of what was sent, where the last copy or a person's no tells more.
 * The moment that is stored is of their no. A copy does not say since when it
 * shows something.
 */
export function newerWord(
  sent: Sent | null,
  currency: Currency,
  shown: string | null,
): { what: Ours; at?: null } | null {
  if (sent?.state === "refused")
    return {
      what: by(didntGoOut(sent, currency, shown)),
      ...((turnedUp(sent, currency) || stillOpen(sent)) && { at: null }),
    };
  const since = foundSince(sent);
  return since === null ? null : { what: by(since), at: null };
}

/** What a person answered, and not who it was nor why. */
export const answered = (
  choice: (typeof decisions.$inferSelect)["choice"],
  about: { rule: string; drafted: boolean },
  /** Whether it was their word that staff did it in Shopify. */
  saidDone: boolean,
) =>
  by(
    // Without a draft there was nothing to decline.
    `A person ${choice === "decline" && !about.drafted ? "answered" : didWhat(choice, about.drafted, saidDone, about.rule === "in_doubt")}.`,
  );

/** What became of a proposal that was to be carried out. */
export function became(...it: Parameters<typeof cameOfIt>): Ours {
  const text = cameOfIt(...it);
  return by(text.endsWith(".") ? text : `${text}.`);
}

/** What the crew did, by the role that did it. Its findings are not in here. */
export const crewDid: Record<string, Ours> = {
  intake: by("Intake read the message."),
  records: by("Records looked up the customer's orders."),
  policy: by("Policy looked at the shop's policy and saved answers."),
  checker: by("The checker looked at the draft."),
};
export const opened = by("The case was opened.");
export const settled = by("Shepley settled on a draft.");

export const whyNot: Record<Stop, Ours> = {
  retired: by("It was retired, or edited into a newer one."),
  wrong: by("Somebody marked it wrong on a case."),
  policy_changed: by(
    "The policy changed since, so it does not count for cases under the new one.",
  ),
  review_due: by(`Nobody has looked at it for ${REVIEW_DAYS} days.`),
};

export const personAnswers = by(
  "A person answers this on the page of the link. No tool can.",
);
export const itRuns = by("It runs now. Look at it with get_case.");
