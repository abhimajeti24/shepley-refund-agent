import { and, desc, gte, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import type { Tx } from "@/db/client";
import { proposals, limits as saved, shopOrderLines } from "@/db/schema";
import { guestLimits } from "@/guest/limits";
import { limitChanges } from "@/lib/changes";
import { moneyInText } from "@/lib/format";
import type { Proposal } from "@/shop/actions";
import { builtIn, limits as policy } from "@/shop/policy";
import { type Currency, currencyOf } from "@/shop/store";
import { most } from "./bounds";

export type Action = Proposal["action"];
export type Limits = Record<
  Action,
  { maxCents: number | null; alwaysAsk: boolean }
> & {
  volume: { customerActions90d: number; workspaceDailyCents: number };
  /**
   * The shop has not set its limits. The amounts hold until it does, but they
   * were chosen in dollars, so no screen shows them.
   */
  unset?: true;
};

const own = (maxCents: number | null) => ({ maxCents, alwaysAsk: false });
/** The policy's limits, until a shop saves its own. */
export const defaultLimits: Limits = {
  refund: own(policy.refund),
  store_credit: own(policy.store_credit),
  replacement: own(policy.replacement),
  cancel_order: own(policy.cancel_order),
  return_label: own(null),
  reply_only: own(null),
  volume: { customerActions90d: 3, workspaceDailyCents: 50_000 },
};

/** What a shop has at version 0. */
export const startingLimits = (currency: Currency): Limits =>
  currency === "USD" ? defaultLimits : { ...defaultLimits, unset: true };

const upTo = (max: number) => z.int().min(0).max(max);
/** The limits as an admin may save them, in whole cents. */
export function LimitsForm(currency: Currency): z.ZodType<Limits> {
  const { actionCents, dayCents, customerActions } = most(currency);
  const withAmount = z.object({
    maxCents: upTo(actionCents),
    alwaysAsk: z.boolean(),
  });
  return z.object({
    refund: withAmount,
    store_credit: withAmount,
    replacement: withAmount,
    cancel_order: withAmount,
    return_label: z.object({ maxCents: z.null(), alwaysAsk: z.boolean() }),
    // The gate lets a reply through before it looks at limits.
    reply_only: z.object({ maxCents: z.null(), alwaysAsk: z.literal(false) }),
    volume: z.object({
      customerActions90d: upTo(customerActions),
      workspaceDailyCents: upTo(dayCents),
    }),
  });
}

/** The limits a saved version holds. Without one, the built-in ones. */
export const overDefaults = (values: unknown): Limits => ({
  ...defaultLimits,
  ...(values as Partial<Limits>),
});

/** The limits in force. Version 0 is the built-in one. */
export async function newestLimits(
  tx: Tx,
): Promise<{ version: number; limits: Limits }> {
  const [latest] = await tx
    .select({ version: saved.version, values: saved.values })
    .from(saved)
    .orderBy(desc(saved.version))
    .limit(1);
  return {
    version: latest?.version ?? builtIn.limitsVersion,
    limits: overDefaults(latest?.values),
  };
}
export const currentLimits = async (tx: Tx): Promise<Limits> =>
  (await newestLimits(tx)).limits;

/** Every version this workspace saved, newest first. */
export async function limitVersions(
  tx: Tx,
): Promise<
  { version: number; limits: Limits; author: string; createdAt: Date }[]
> {
  // ponytail: all of them; pages once a shop has hundreds.
  const rows = await tx.select().from(saved).orderBy(desc(saved.version));
  return rows.map(({ version, values, author, createdAt }) => ({
    version,
    limits: overDefaults(values),
    author,
    createdAt,
  }));
}

const words: Record<Action, string> = {
  refund: "refunds",
  store_credit: "store credit",
  replacement: "replacements",
  return_label: "return labels",
  cancel_order: "cancellations",
  reply_only: "replies",
};

/**
 * Why an action worth this much stops at a limit, or null when it does not. The
 * gate and the preview both ask here, so they cannot disagree.
 */
export function atLimit(
  limits: Limits,
  action: Action,
  valueCents: number,
  currency: Currency,
): { rule: "over_limit" | "always_ask"; why: string } | null {
  const { maxCents, alwaysAsk } = limits[action];
  if (maxCents !== null && valueCents > maxCents)
    return {
      rule: "over_limit",
      why: `${moneyInText(valueCents, currency)} is above the ${moneyInText(maxCents, currency)} limit for ${words[action]}.`,
    };
  if (alwaysAsk)
    return {
      rule: "always_ask",
      why: `The shop asks to see all ${words[action]}.`,
    };
  return null;
}

/**
 * What each draft counts for at its limit, in the order given. A replacement
 * counts what was paid for the items.
 */
export async function valuesOf(
  tx: Tx,
  drafts: Pick<Proposal, "action" | "lines" | "amountCents">[],
): Promise<number[]> {
  const lines = drafts.flatMap((d) =>
    d.action === "replacement" ? d.lines : [],
  );
  const paid = new Map<string, number>();
  if (lines.length) {
    const rows = await tx
      .select({ id: shopOrderLines.id, unitCents: shopOrderLines.unitCents })
      .from(shopOrderLines)
      .where(
        inArray(shopOrderLines.id, [...new Set(lines.map((l) => l.lineId))]),
      );
    for (const row of rows) paid.set(row.id, row.unitCents);
  }
  return drafts.map((d) =>
    d.action === "replacement"
      ? d.lines.reduce(
          (sum, l) => sum + (paid.get(l.lineId) ?? 0) * l.quantity,
          0,
        )
      : (d.amountCents ?? 0),
  );
}

/**
 * Saves a new version of the limits, made from the version the person saw.
 * "changed" when that is no longer the newest, and "same" when nothing differs.
 */
export async function saveLimits(
  tx: Tx,
  member: Member,
  next: Limits,
  basedOn: number,
): Promise<"ok" | "forbidden" | "changed" | "same" | "full"> {
  if (!hasRole(member.role, "admin")) return "forbidden";
  // Held to the end of the transaction, so of two saves one sees the other.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('limits:' || current_setting('app.workspace_id', true)))`,
  );
  const { version, limits } = await newestLimits(tx);
  if (version !== basedOn) return "changed";
  const currency = await currencyOf(tx);
  const before = version ? limits : startingLimits(currency);
  // Every version in the list says what it changed.
  if (!limitChanges(before, next, currency).length) return "same";
  if (member.guest && version >= guestLimits.versions) return "full";
  await tx.insert(saved).values({
    workspaceId: sql`current_setting('app.workspace_id', true)`,
    version: version + 1,
    values: next,
    author: member.userId,
  });
  return "ok";
}

const DAY = 86_400_000;
/**
 * How many drafts of the last 90 days would have stopped at a limit with these
 * and did not with the saved ones, and the other way round. Of the drafts no
 * person wrote, without the replies, which have no limit. Reads only.
 */
export async function previewLimits(
  tx: Tx,
  next: Limits,
  now: Date,
): Promise<{ of: number; more: number; fewer: number }> {
  const drafts = await tx
    .select({
      action: proposals.action,
      lines: proposals.lines,
      amountCents: proposals.amountCents,
    })
    .from(proposals)
    .where(
      and(
        inArray(proposals.author, ["crew", "agent"]),
        ne(proposals.action, "reply_only"),
        gte(proposals.createdAt, new Date(+now - 90 * DAY)),
      ),
    );
  const values = await valuesOf(tx, drafts);
  const limits = await currentLimits(tx);
  const currency = await currencyOf(tx);
  const stops = (l: Limits) =>
    drafts.map((d, i) => atLimit(l, d.action, values[i], currency) !== null);
  const [before, after] = [stops(limits), stops(next)];
  return {
    of: drafts.length,
    more: after.filter((stopped, i) => stopped && !before[i]).length,
    fewer: before.filter((stopped, i) => stopped && !after[i]).length,
  };
}
