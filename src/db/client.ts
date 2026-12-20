import { attachDatabasePool } from "@vercel/functions";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "@/lib/env";
import { dropData } from "@/lib/log";
import * as authSchema from "./auth-schema";
import * as schema from "./schema";

const pool = (connectionString: string) => {
  const p = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 10_000,
  });
  // Neon closes idle connections. Without a listener that would end the process.
  p.on("error", (e) => console.error("idle database connection:", e.message));
  // On Vercel, closes idle connections before the function is paused.
  attachDatabasePool(p);
  return p;
};

// Not exported: withWorkspace is the only way to shop data.
const shopPool = pool(env.DATABASE_URL);

/** Sign-in tables only. This role has no rights on shop data. */
export const authDb = drizzle(pool(env.AUTH_DATABASE_URL), {
  schema: authSchema,
});

type ShopDb = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<ShopDb["transaction"]>[0]>[0];

/**
 * Runs `fn` in a transaction that can see and change one workspace's rows.
 * The setting ends with the transaction, so a pooled connection never carries
 * it into the next request.
 */
export async function withWorkspace<T>(
  workspaceId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (!workspaceId) throw new Error("withWorkspace needs a workspace id");
  // Given a pool, Drizzle never returns a connection whose "begin" failed, so
  // a few of those would leave every later request waiting. This one is always
  // returned, and thrown away if it was lost.
  const client = await shopPool.connect();
  let lost: Error | undefined;
  const onLost = (e: Error) => {
    lost = e;
  };
  // Without a listener, losing the connection halfway would end the process.
  client.on("error", onLost);
  try {
    return await drizzle(client, { schema }).transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.workspace_id', ${workspaceId}, true)`,
      );
      return fn(tx);
    });
  } catch (e) {
    return dropData(e);
  } finally {
    client.release(lost);
    client.off("error", onLost);
  }
}
