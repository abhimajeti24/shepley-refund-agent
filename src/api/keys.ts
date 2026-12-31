import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { hasLeft, type Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { apiKey } from "@/db/auth-schema";
import { authDb, authTransaction } from "@/db/client";
import { dropData } from "@/lib/log";
import { keyLimits } from "./facts";

export type KeyRow = {
  id: string;
  name: string;
  prefix: string;
  /** The id of who made it, also once they are gone. Older rows can have none. */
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
  let gone = false;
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
      prefix: key.slice(0, keyLimits.prefix),
      hash: hashOf(key),
      createdBy: member.userId,
    });
    // The new row holds the shop's row, which taking somebody out needs too. So
    // whoever is gone is seen here, or goes after this and leaves their name.
    gone = await hasLeft(member, tx);
    if (gone) tx.rollback();
    return { key, id };
  }).catch((e) => (gone ? ("forbidden" as const) : dropData(e)));
}

/** Active keys before revoked ones, each newest first, 100 at most. */
export async function listKeys(member: Member): Promise<KeyRow[]> {
  if (!hasRole(member.role, "admin")) return [];
  return (
    authDb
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
      // A script may make and revoke one on every deploy.
      .limit(100)
      .catch(dropData)
  );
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
 * Keys over their minute, by hash, and until when. They are answered from here,
 * so that too many requests cost the database nothing. Only keys that exist get
 * in. One revoked meanwhile still hears "too many" until its time is over.
 */
const refused = new Map<string, number>();

const wait = (until: number, now: Date) => ({
  retryAfter: Math.ceil((until - now.getTime()) / 1000),
});

/**
 * Who a request's key belongs to, counted against its minute. The hash names
 * the key, so this is the one query that does not know the workspace yet.
 */
export async function checkKey(
  headers: Headers,
  now = new Date(),
): Promise<KeyUse | "bad_key" | { retryAfter: number }> {
  const key = bearer.exec(headers.get("authorization") ?? "")?.[1];
  if (!key) return "bad_key";
  const hash = hashOf(key);
  const until = refused.get(hash);
  if (until !== undefined && now.getTime() < until) return wait(until, now);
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
    .where(and(eq(apiKey.hash, hash), isNull(apiKey.revokedAt)))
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
  // Another server's clock may be a little off.
  const left = Math.min(60_000, start.getTime() + 60_000 - now.getTime());
  for (const [other, end] of refused)
    if (end <= now.getTime()) refused.delete(other);
  refused.set(hash, now.getTime() + left);
  return wait(now.getTime() + left, now);
}
