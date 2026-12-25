import { setTimeout as wait } from "node:timers/promises";
import { and, asc, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm";
import { hasRole, ROLES } from "@/auth/roles";
import { member, user } from "@/db/auth-schema";
import { authDb, withWorkspace } from "@/db/client";
import { askMails, asks, cases, decisions, proposals } from "@/db/schema";
import type { Rule } from "@/gate/gate";
import type { Action } from "@/gate/limits";
import { env } from "@/lib/env";
import { dollars } from "@/lib/format";
import { dropData, logError } from "@/lib/log";
import { MailRefused, sendMail } from "@/lib/mail";
import { product } from "@/lib/product";
import { stillWaits } from "./queries";

export type MailKind = "first" | "reminder";
type Recipient = { userId: string; email: string };

/** The addresses are read from the sign-in tables: approvers and admins who want mail, no guests. */
export async function wanting(workspaceId: string): Promise<Recipient[]> {
  return authDb
    .select({ userId: user.id, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, workspaceId),
        inArray(
          member.role,
          ROLES.filter((role) => hasRole(role, "approver")),
        ),
        eq(member.askMail, true),
        eq(user.guest, false),
      ),
    )
    .orderBy(asc(user.id))
    .catch(dropData);
}

/** Why an ask waits, after "Why: ". A forgotten gate rule does not compile. */
const reasons: Record<
  | Rule
  | "more_than_one_action"
  | "facts_changed"
  | "undone"
  | "unable"
  | "broken"
  | "stuck"
  | "model_unavailable"
  | "recording_over",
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
  declined: "a person said no to this before.",
  undone: "a person stopped this before it went out.",
  unable: "the shop could not carry this out.",
  broken: `${product.name} could not finish this one.`,
  model_unavailable: "no model is connected here.",
  more_than_one_action: "it needs more than one action.",
  stuck: `${product.name} got stuck on this one.`,
  recording_over: "the recording this case plays has ended.",
};
const reasonOf = new Map(Object.entries(reasons));

function inWords(action: Action, amountCents: number | null): string {
  // The shop refuses a draft without its amount, and then a person is asked.
  const amount = amountCents === null ? null : dollars(amountCents);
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
  p: { action: Action; amountCents: number | null } | null,
  kind: MailKind,
): { subject: string; text: string } {
  const would = p && inWords(p.action, p.amountCents);
  const short = would?.replace(/^a /, "");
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
      `Why: ${why}${would ? `\nIt would do: ${would}.` : ""}`,
      `${env.BETTER_AUTH_URL}/asks/${ask.id}`,
      "You decide on that page, where you see the whole case. This mail leaves out the customer and what they wrote.",
      `To stop these mails, open ${env.BETTER_AUTH_URL}/account`,
    ].join("\n\n"),
  };
}

/** How many mails about asks one person gets in a UTC day. Sign-in links share the host's 100. */
const MOST_A_DAY = 20;
const DAY = 86_400_000;
/** How long between two looks, and how many of them, to see whether another mail to the same person is done. */
const [LOOK_AGAIN, LOOKS] = [500, 40];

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
 * One mail to one person, unless it went out, the ask no longer waits or they
 * had enough today. The row is written after the sending: a crash between the
 * two sends again under the same key, and Resend delivers that once. The other
 * way round, the crash would lose the mail.
 */
async function mailOne(
  workspaceId: string,
  askId: string,
  kind: MailKind,
  now: Date,
  { userId, email }: Recipient,
): Promise<void> {
  const attempt = () =>
    withWorkspace(workspaceId, async (tx) => {
      // One mail at a time for each person, or many at once would all count the
      // last free place. Not waited for in here: that would hold a connection.
      // ponytail: the sending does hold one, for 10 seconds at most.
      const { rows } = await tx.execute<{ free: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtext(${`ask-mail:${userId}`})) as free`,
      );
      if (!rows[0].free) return "busy";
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
      if (!found) return "done";
      // Counted in this workspace alone: a person is a member of only one.
      const today = new Date(Math.floor(+now / DAY) * DAY);
      const tomorrow = new Date(+today + DAY);
      const count = (which?: SQL) =>
        sql<number>`count(*) filter (where ${which})::int`;
      const [had] = await tx
        .select({
          already: count(
            and(eq(askMails.askId, askId), eq(askMails.kind, kind)),
          ),
          today: count(
            and(
              gte(askMails.createdAt, today),
              lt(askMails.createdAt, tomorrow),
            ),
          ),
        })
        .from(askMails)
        .where(eq(askMails.userId, userId));
      if (had.already || had.today >= MOST_A_DAY) return "done";

      const { rule, action, amountCents } = found;
      try {
        await sendMail({
          to: email,
          ...askMail(
            { id: askId, rule },
            action && { action, amountCents },
            kind,
          ),
          key: `ask-mail/${askId}/${userId}/${kind}`,
        });
      } catch (e) {
        if (!(e instanceof MailRefused)) throw e;
        logError("ask mail", e);
        return "done";
      }
      await tx.insert(askMails).values({
        workspaceId: sql`current_setting('app.workspace_id', true)`,
        askId,
        userId,
        kind,
        createdAt: now,
      });
      return "done";
    });
  for (let look = 1; (await attempt()) === "busy"; look++) {
    if (look >= LOOKS)
      throw new Error("another mail to this person is still being sent");
    await wait(LOOK_AGAIN);
  }
}
