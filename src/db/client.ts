import { attachDatabasePool } from "@vercel/functions";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import pg from "pg";
import { env } from "@/lib/env";
import { dropData } from "@/lib/log";
import * as authSchema from "./auth-schema";
import * as schema from "./schema";

const pool = (connectionString: string, max = 5) => {
  const p = new pg.Pool({
    connectionString,
    max,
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
const authPool = pool(env.AUTH_DATABASE_URL);
// A renewal keeps its connection while Shopify is asked. With those of the
// sign-in, a Shopify that hangs would soon have all, and nobody could sign in.
const renewalPool = pool(env.AUTH_DATABASE_URL, 2);
// The same for what calls to a model cost: a server that hangs with a lock on
// that keeps the others waiting, and signing in is not to wait with them.
const allowancePool = pool(env.AUTH_DATABASE_URL, 2);

/** The sign-in tables, and of a shop only `stores`, which holds the tokens of Shopify. */
export const authDb = drizzle(authPool, { schema: authSchema });

/**
 * Lends one connection. Given a pool, Drizzle never returns a connection whose
 * "begin" failed, so a few of those would leave every later request waiting.
 * This one is always returned, and thrown away if it was lost.
 */
async function connected<T>(
  from: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await from.connect();
  let lost: Error | undefined;
  const onLost = (e: Error) => {
    lost = e;
  };
  // Without a listener, losing the connection halfway would end the process.
  client.on("error", onLost);
  try {
    return await fn(client);
  } finally {
    client.release(lost);
    client.off("error", onLost);
  }
}

type AuthDb = NodePgDatabase<typeof authSchema>;
export type AuthTx = Parameters<Parameters<AuthDb["transaction"]>[0]>[0];

const transactionOn =
  (from: pg.Pool) =>
  <T>(fn: (tx: AuthTx) => Promise<T>) =>
    connected(from, (client) =>
      drizzle(client, { schema: authSchema }).transaction(fn),
    );
/** A transaction on the sign-in tables. Use this, not authDb.transaction. */
export const authTransaction = transactionOn(authPool);
/** The same, and only for renewing the access to a store. */
export const renewalTransaction = transactionOn(renewalPool);
/** The same, and only for what calls to a model cost. */
export const allowanceTransaction = transactionOn(allowancePool);

type ShopDb = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<ShopDb["transaction"]>[0]>[0];

/**
 * Runs `fn` in a transaction that can see and change one workspace's rows.
 * The setting ends with the transaction, so a pooled connection never carries
 * it into the next request. `config` goes into the "begin" itself, before any
 * query, and ends with the transaction too.
 */
export async function withWorkspace<T>(
  workspaceId: string,
  fn: (tx: Tx) => Promise<T>,
  config?: PgTransactionConfig,
): Promise<T> {
  if (!workspaceId) throw new Error("withWorkspace needs a workspace id");
  return connected(shopPool, (client) =>
    drizzle(client, { schema }).transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.workspace_id', ${workspaceId}, true)`,
      );
      return fn(tx);
    }, config),
  ).catch(dropData);
}
