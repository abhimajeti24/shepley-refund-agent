import { z } from "zod";
import { askedAbout, cameOfIt } from "@/app/(app)/cases/[id]/story";
import { MCP } from "@/connect/scopes";
import { type decisions, proposals } from "@/db/schema";
import { didWhat, money } from "@/lib/format";
import { REVIEW_DAYS, type Stop } from "@/memory/answers";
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
        order_number: p.orderNumber,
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

/** What a person answered, and not who it was nor why. */
export const answered = (
  choice: (typeof decisions.$inferSelect)["choice"],
  about: { rule: string; drafted: boolean },
  /** Whether it was their word that staff did it in Shopify. */
  saidDone: boolean,
) =>
  by(
    `A person ${didWhat(choice, about.drafted, saidDone, about.rule === "in_doubt")}.`,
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
