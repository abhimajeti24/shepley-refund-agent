import { desc, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import type { Tx } from "@/db/client";
import { policyVersions, stores } from "@/db/schema";
import { guestLimits } from "@/guest/limits";
import { policyChanges } from "@/lib/changes";
import { inForce } from "@/memory/answers";
import { newestBook } from "./book";
import { clauseProblem, most, oneLine } from "./clause";
import { builtIn, builtInDays, type Days } from "./policy";

/** What a shop may change in its policy: the day counts, and clauses of its own. */
export type PolicyDraft = { days: Days; clauses: string[] };

const days = z.int().min(1).max(most.days);
const clause = z
  .string()
  .transform(oneLine)
  .superRefine((text, ctx) => {
    const message = clauseProblem(text);
    if (message) ctx.addIssue({ code: "custom", message });
  });
/** It as an admin may save it, each clause made one line. */
export const PolicyForm: z.ZodType<PolicyDraft> = z.object({
  days: z.object({
    returnDays: days,
    reportDays: days,
    lostAfterDays: days,
    priceClaimDays: days,
  }),
  clauses: z.array(clause).max(most.clauses),
});

/** What a shop's policy is before it saves its own. */
export const startingPolicy: { version: number; policy: PolicyDraft } = {
  version: builtIn.policyVersion,
  policy: { days: builtInDays, clauses: [] },
};

/** Every version this workspace saved, newest first. */
export async function savedPolicies(
  tx: Tx,
): Promise<
  { version: number; policy: PolicyDraft; author: string; createdAt: Date }[]
> {
  // ponytail: all of them; pages once a shop has hundreds.
  const rows = await tx
    .select()
    .from(policyVersions)
    .orderBy(desc(policyVersions.version));
  return rows.map(({ version, days, clauses, author, createdAt }) => ({
    version,
    policy: { days, clauses },
    author,
    createdAt,
  }));
}

/** The shop's part of the policy in force. */
export async function newestPolicy(
  tx: Tx,
): Promise<{ version: number; policy: PolicyDraft }> {
  const [latest] = await tx
    .select()
    .from(policyVersions)
    .orderBy(desc(policyVersions.version))
    .limit(1);
  if (!latest) return startingPolicy;
  const { version, days, clauses } = latest;
  return { version, policy: { days, clauses } };
}

/** Held to the end of the transaction, so of two saves one sees the other. */
const oneAtATime = (tx: Tx) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('policy:' || current_setting('app.workspace_id', true)))`,
  );
/** Who says that the policy in force is their store's. There is no such row in a sample shop. */
const confirmedBy = (member: Member) => ({
  policyConfirmedBy: member.userId,
  policyConfirmedAt: sql`now()`,
});

/**
 * An admin says yes to the version of the policy they saw. "changed" when that
 * is no longer the newest. Whoever said so first stays the one who did.
 */
export async function confirmPolicy(
  tx: Tx,
  member: Member,
  version: number,
): Promise<"ok" | "forbidden" | "changed"> {
  if (!hasRole(member.role, "admin")) return "forbidden";
  await oneAtATime(tx);
  if ((await newestPolicy(tx)).version !== version) return "changed";
  await tx
    .update(stores)
    .set(confirmedBy(member))
    .where(isNull(stores.policyConfirmedAt));
  return "ok";
}

/**
 * Saves a new version of the policy, made from the version the person saw, and
 * so confirms it for a store.
 * "changed" when that is no longer the newest, and "same" when nothing differs.
 * It reads the form once more, so that no caller can write what it refuses.
 */
export async function savePolicy(
  tx: Tx,
  member: Member,
  next: PolicyDraft,
  basedOn: number,
): Promise<"ok" | "forbidden" | "changed" | "same" | "full"> {
  if (!hasRole(member.role, "admin")) return "forbidden";
  const draft = PolicyForm.parse(next);
  await oneAtATime(tx);
  const { version, policy } = await newestPolicy(tx);
  if (version !== basedOn) return "changed";
  // Every version in the list says what it changed.
  if (!policyChanges(policy, draft).length) return "same";
  if (member.guest && (await tx.$count(policyVersions)) >= guestLimits.versions)
    return "full";
  await tx.insert(policyVersions).values({
    workspaceId: sql`current_setting('app.workspace_id', true)`,
    version: version + 1,
    ...draft,
    author: member.userId,
  });
  await tx.update(stores).set(confirmedBy(member));
  return "ok";
}

/**
 * The saved answers in force that a new version stops: all of them, until a
 * person confirms each. `forGood` are those that cannot be confirmed, because
 * they are about a late parcel and the days to report damage change. Reads only.
 */
export async function whatStops(
  tx: Tx,
  next: PolicyDraft,
  now: Date,
): Promise<{ answers: number; forGood: number }> {
  const { policyVersion, days } = await newestBook(tx);
  const answers = await inForce(tx, now, policyVersion);
  const late = answers.filter((a) => a.kind === "late_parcel");
  return {
    answers: answers.length,
    forGood: next.days.reportDays === days.reportDays ? 0 : late.length,
  };
}
