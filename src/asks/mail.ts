import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { Member } from "@/auth/guard";
import { hasRole, ROLES } from "@/auth/roles";
import { member, user } from "@/db/auth-schema";
import { authDb, withWorkspace } from "@/db/client";
import { askMails, asks, cases, decisions, proposals } from "@/db/schema";
import type { Rule } from "@/gate/gate";
import type { Action } from "@/gate/limits";
import { env } from "@/lib/env";
import { money } from "@/lib/format";
import { dropData, logError } from "@/lib/log";
import { MailRefused, sendMail } from "@/lib/mail";
import { product } from "@/lib/product";
import { doneByHand } from "@/shop/by-hand";
import { type Currency, currencyIn, storeOf } from "@/shop/store";
import { stillWaits } from "./queries";

export type MailKind = "first" | "reminder";
type Recipient = { userId: string; email: string };

const mayAnswer = inArray(
  member.role,
  ROLES.filter((role) => hasRole(role, "approver")),
);

/** The addresses are read from the sign-in tables: approvers and admins who want mail, no guests. */
export async function wanting(workspaceId: string): Promise<Recipient[]> {
  return authDb
    .select({ userId: user.id, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        mayAnswer,
        eq(member.askMail, true),
        eq(user.guest, false),
      ),
    )
    .orderBy(asc(user.id))
    .catch(dropData);
}

/** Someone's own row, if its role gets mail now. The session may be behind it. */
const ownRow = ({ userId, workspaceId }: Member) =>
  and(
    eq(member.userId, userId),
    eq(member.organizationId, workspaceId),
    mayAnswer,
  );

/** Whether someone wants mail. Null for those who get none anyway. */
export async function wantsMail(who: Member): Promise<boolean | null> {
  if (who.guest) return null;
  const [row] = await authDb
    .select({ on: member.askMail })
    .from(member)
    .where(ownRow(who))
    .catch(dropData);
  return row?.on ?? null;
}

/** Someone turns their own mails on or off. */
export async function setAskMail(
  who: Member,
  on: boolean,
): Promise<"ok" | "forbidden"> {
  if (who.guest) return "forbidden";
  const changed = await authDb
    .update(member)
    .set({ askMail: on })
    .where(ownRow(who))
    .returning({ id: member.id })
    .catch(dropData);
  return changed.length ? "ok" : "forbidden";
}

/** Why an ask waits, after "Why: ". A forgotten gate rule does not compile. */
const reasons: Record<
  | Rule
  | "more_than_one_action"
  | "facts_changed"
  | "undone"
  | "unable"
  | "taken_back"
  | "not_closed"
  | "in_doubt"
  | "broken"
  | "stuck"
  | "model_unavailable"
  | "recording_over"
  | "shopify_down"
  | "store_gone"
  | "site_stopped"
  | "ai_stopped"
  | "no_allowance"
  | "does_not_fit"
  | "unseen_order",
  string
> = {
  refused: "the shop would refuse this.",
  citation: "the draft names no clause that is in the policy.",
  own_clause: "it rests on a clause the shop wrote itself.",
  over_limit: `it is above what ${product.name} may do alone.`,
  always_ask: "the shop wants to be asked about this every time.",
  volume: "it is past what the shop lets through for one customer or one day.",
  late_parcel:
    "the parcel was late, and the policy does not say how that counts.",
  facts_changed: "the order changed before this went out.",
  missing_fact: `a fact ${product.name} needs is not in the order.`,
  suspicious_message: `the message may be trying to instruct ${product.name}.`,
  checker: `${product.name}'s own checker disagrees with the draft.`,
  policy_silent: "the policy does not cover this.",
  policy_conflict: "the policy says two different things here.",
  final_sale_damage: "a final-sale item was reported as damaged.",
  person_decides: "the policy leaves this to a person.",
  answer_misused: "a saved answer did not fit.",
  off_record: "the order itself does not bear the draft out.",
  declined: "a person said no to this before.",
  undone: "a person stopped this before it went out.",
  unable: "the shop could not carry this out.",
  taken_back: "a person stopped this before the case closed.",
  not_closed: "the case may have had another action already.",
  in_doubt: `${product.name} cannot tell whether this went out.`,
  broken: `${product.name} could not finish this one.`,
  model_unavailable: "no model is connected here.",
  more_than_one_action: "it needs more than one action.",
  stuck: `${product.name} got stuck on this one.`,
  recording_over: "the recording this case plays has ended.",
  no_due_date: "the parcel has no date from Shopify.",
  real_shop: "a person approves everything in a real shop.",
  shopify_down: "the orders could not be copied from Shopify.",
  store_gone: `${product.name} can no longer read the orders in Shopify.`,
  site_stopped: `${product.name} was stopped for all shops before this went out.`,
  ai_stopped: `${product.name}'s AI was stopped when this case came to it.`,
  no_allowance: "the shop had no AI to go on with.",
  does_not_fit: `the customer has an order of a kind ${product.name} cannot work on.`,
  unseen_order: "the message names an order that Shopify does not show.",
};
const reasonOf = new Map(Object.entries(reasons));

/** What a draft would do, and what its shop sells in. */
type Draft = {
  action: Action;
  amountCents: number | null;
  currency: Currency;
  /** Whether it is about a connected store. */
  inStore?: boolean;
};

function inWords({ action, amountCents, currency }: Draft): string {
  // The shop refuses a draft without its amount, and then a person is asked.
  const amount = amountCents === null ? null : money(amountCents, currency);
  return {
    refund: amount ? `a refund of ${amount}` : "a refund",
    store_credit: amount ? `${amount} in store credit` : "store credit",
    replacement: "a replacement",
    return_label: "a return label",
    cancel_order: amount
      ? `cancelling the order and refunding ${amount}`
      : "cancelling the order",
    reply_only: "a reply",
  }[action];
}

/**
 * Names no customer and no order, and quotes nothing: it is handed only what it
 * may say. The same words each time, or Resend would not take a repeat for one.
 */
export function askMail(
  ask: { id: string; rule: string },
  p: Draft | null,
  kind: MailKind,
): { subject: string; text: string } {
  const would = p && inWords(p);
  const short = would?.replace(/^a /, "");
  const does =
    ask.rule === "in_doubt"
      ? "It is about"
      : p?.inStore && doneByHand(p.action)
        ? "Your staff would do this in Shopify"
        : "It would do";
  const why = reasonOf.get(ask.rule) ?? "It needs a person's answer.";
  const first = kind === "first";
  return {
    subject: first
      ? `A case is waiting for you${short ? `: ${short}` : ""}`
      : `Still waiting: ${short ?? "a case for you"}`,
    text: [
      first
        ? `${product.name} stopped at a case and needs a person.`
        : `This case has waited for a day. ${product.name} stopped at it and needs a person.`,
      `Why: ${why}${would ? `\n${does}: ${would}.` : ""}`,
      `${env.BETTER_AUTH_URL}/asks/${ask.id}`,
      "You decide on that page, where you see the whole case. This mail leaves out the customer and what they wrote.",
      `To stop these mails, open ${env.BETTER_AUTH_URL}/account`,
    ].join("\n\n"),
  };
}

/**
 * How many mails about asks one person gets in a UTC day. A mail that failed
 * keeps its place, so after an outage a person may get none for the rest of
 * that day. The app still shows the case. This does not protect the sign-in
 * links from many busy people: `mailLimits` in src/lib/mail.ts does, for the
 * whole site.
 */
export const MOST_A_DAY = 20;
const DAY = 86_400_000;
/** Resend forgets a key after 24 hours, and would then deliver a repeat as a second mail. */
const REPEATS_FOR = 23 * 3_600_000;

/** Sends what has not been sent. Throws when a mail may still be accepted later. */
export async function mailAsk(
  workspaceId: string,
  askId: string,
  kind: MailKind,
  now: Date,
): Promise<void> {
  const failed: unknown[] = [];
  // One person's trouble is not the next one's.
  for (const to of await wanting(workspaceId))
    await mailOne(workspaceId, askId, kind, now, to).catch((e) =>
      failed.push(e),
    );
  if (failed.length) throw failed[0];
}

/**
 * One mail to one person: its place is taken, it is sent, it is marked as done.
 * The sending is outside any transaction, so that Resend being slow holds no
 * connection. After a crash or a lost answer the next call finds the place and
 * sends again. So may two calls at once. That it arrives once rests on the key,
 * the same each time.
 */
async function mailOne(
  workspaceId: string,
  askId: string,
  kind: MailKind,
  now: Date,
  { userId, email }: Recipient,
): Promise<void> {
  const about = await takePlace(workspaceId, askId, kind, now, userId);
  if (!about) return;
  const { rule, action, ...rest } = about;
  try {
    await sendMail({
      about: "case",
      to: email,
      ...askMail({ id: askId, rule }, action && { action, ...rest }, kind),
      key: `ask-mail/${askId}/${userId}/${kind}`,
    });
  } catch (e) {
    if (!(e instanceof MailRefused)) throw e;
    logError("ask mail", e);
  }
  await withWorkspace(workspaceId, (tx) =>
    tx
      .update(askMails)
      .set({ doneAt: new Date() })
      .where(thisMail(askId, userId, kind)),
  );
}

const thisMail = (askId: string, userId: string, kind: MailKind) =>
  and(
    eq(askMails.askId, askId),
    eq(askMails.userId, userId),
    eq(askMails.kind, kind),
  );

/**
 * What the mail is about, once it has its place among this person's mails of
 * the day. Null if it is not to be sent: the ask no longer waits, the mail is
 * done or too old to repeat, or the day is full.
 */
const takePlace = (
  workspaceId: string,
  askId: string,
  kind: MailKind,
  now: Date,
  userId: string,
) =>
  withWorkspace(workspaceId, async (tx) => {
    // One at a time for each person, or many would all count the last free place.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`ask-mail:${userId}`}))`,
    );
    const [found] = await tx
      .select({
        rule: asks.rule,
        action: proposals.action,
        amountCents: proposals.amountCents,
      })
      .from(asks)
      .innerJoin(cases, eq(cases.id, asks.caseId))
      .leftJoin(decisions, eq(decisions.askId, asks.id))
      .leftJoin(proposals, eq(proposals.id, asks.proposalId))
      .where(and(eq(asks.id, askId), stillWaits));
    if (!found) return null;
    const store = await storeOf(tx);
    const about = {
      ...found,
      currency: currencyIn(store),
      inStore: store !== null,
    };
    const [earlier] = await tx
      .select({ createdAt: askMails.createdAt, doneAt: askMails.doneAt })
      .from(askMails)
      .where(thisMail(askId, userId, kind));
    if (earlier)
      return !earlier.doneAt && +now - +earlier.createdAt < REPEATS_FOR
        ? about
        : null;
    // Counted in this workspace alone: a person is a member of only one.
    const today = new Date(Math.floor(+now / DAY) * DAY);
    const had = await tx.$count(
      askMails,
      and(
        eq(askMails.userId, userId),
        gte(askMails.createdAt, today),
        lt(askMails.createdAt, new Date(+today + DAY)),
      ),
    );
    if (had >= MOST_A_DAY) return null;
    await tx.insert(askMails).values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      askId,
      userId,
      kind,
      createdAt: now,
    });
    return about;
  });
