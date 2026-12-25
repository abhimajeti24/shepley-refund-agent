import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { apiKey } from "@/db/auth-schema";
import { authDb, authTransaction } from "@/db/client";
import { dropData } from "@/lib/log";

export const keyLimits = {
  active: 10,
  guestActive: 1,
  guestEver: 20,
  perMinute: 60,
  name: 60,
} as const;

export type KeyRow = {
  id: string;
  name: string;
  prefix: string;
  /** The id of who made it, or null once they are gone. */
  by: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

export type KeyUse = { workspaceId: string; keyId: string; guest: boolean };

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

/** The key is given back here and nowhere else: only its hash is stored. */
export async function makeKey(
  member: Member,
  name: string,
): Promise<
  { key: string; id: string } | "forbidden" | "bad_name" | "too_many"
> {
  if (!hasRole(member.role, "admin")) return "forbidden";
  const trimmed = name.trim();
  // Postgres cannot store a NUL.
  if (!trimmed || trimmed.length > keyLimits.name || trimmed.includes("\0"))
    return "bad_name";
  const key = `shp_${randomBytes(32).toString("base64url")}`;
  const id = randomUUID();
  return authTransaction(async (tx) => {
    // One at a time, or two at once would both count the last free place.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`keys:${member.workspaceId}`}))`,
    );
    const [{ ever, active }] = await tx
      .select({
        ever: count(),
        active:
          sql<number>`count(*) filter (where ${apiKey.revokedAt} is null)`.mapWith(
            Number,
          ),
      })
      .from(apiKey)
      .where(eq(apiKey.organizationId, member.workspaceId));
    const full = member.guest
      ? active >= keyLimits.guestActive || ever >= keyLimits.guestEver
      : active >= keyLimits.active;
    if (full) return "too_many" as const;
    await tx.insert(apiKey).values({
      id,
      organizationId: member.workspaceId,
      name: trimmed,
      prefix: key.slice(0, 12),
      hash: hashOf(key),
      createdBy: member.userId,
    });
    return { key, id };
  }).catch(dropData);
}

/** Active keys before revoked ones, each newest first. */
export async function listKeys(member: Member): Promise<KeyRow[]> {
  if (!hasRole(member.role, "admin")) return [];
  return authDb
    .select({
      id: apiKey.id,
      name: apiKey.name,
      prefix: apiKey.prefix,
      by: apiKey.createdBy,
      createdAt: apiKey.createdAt,
      lastUsedAt: apiKey.lastUsedAt,
      revokedAt: apiKey.revokedAt,
    })
    .from(apiKey)
    .where(eq(apiKey.organizationId, member.workspaceId))
    .orderBy(sql`${apiKey.revokedAt} is not null`, desc(apiKey.createdAt))
    .catch(dropData);
}

/** A key already revoked is `not_found`: there is nothing left to stop. */
export async function revokeKey(
  member: Member,
  id: string,
): Promise<"ok" | "forbidden" | "not_found"> {
  if (!hasRole(member.role, "admin")) return "forbidden";
  const revoked = await authDb
    .update(apiKey)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiKey.id, id),
        eq(apiKey.organizationId, member.workspaceId),
        isNull(apiKey.revokedAt),
      ),
    )
    .returning({ id: apiKey.id })
    .catch(dropData);
  return revoked.length ? "ok" : "not_found";
}

const bearer = /^Bearer (shp_[A-Za-z0-9_-]{43})$/;

/**
 * Who a request's key belongs to, counted against its minute. The hash names
 * the key, so this is the one query that does not know the workspace yet.
 */
export async function useKey(
  headers: Headers,
  now = new Date(),
): Promise<KeyUse | "bad_key" | { retryAfter: number }> {
  const key = bearer.exec(headers.get("authorization") ?? "")?.[1];
  if (!key) return "bad_key";
  const at = sql`${now.toISOString()}::timestamptz`;
  // A minute runs from the first request in it, not from when the key was made.
  const over = sql`(${apiKey.windowCount} = 0 or ${apiKey.windowStart} <= ${at} - interval '60 seconds')`;
  // One statement: its lock on the row makes requests at once count in turn.
  const [used] = await authDb
    .update(apiKey)
    .set({
      windowStart: sql`case when ${over} then ${at} else ${apiKey.windowStart} end`,
      windowCount: sql`case when ${over} then 1 else ${apiKey.windowCount} + 1 end`,
      lastUsedAt: now,
    })
    .where(and(eq(apiKey.hash, hashOf(key)), isNull(apiKey.revokedAt)))
    .returning({
      workspaceId: apiKey.organizationId,
      keyId: apiKey.id,
      count: apiKey.windowCount,
      start: apiKey.windowStart,
      // Written out: Drizzle drops table names here, and both have an `id`.
      guest: sql<boolean>`exists (select 1 from auth."user" u where u.id = api_key.organization_id and u.guest)`,
    })
    .catch(dropData);
  if (!used) return "bad_key";
  const { count: requests, start, ...use } = used;
  if (requests <= keyLimits.perMinute) return use;
  const left = Math.ceil((start.getTime() + 60_000 - now.getTime()) / 1000);
  // Another server's clock may be a little off.
  return { retryAfter: Math.min(60, Math.max(1, left)) };
}
