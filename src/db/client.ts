import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "@/lib/env";
import * as authSchema from "./auth-schema";
import * as schema from "./schema";

const pool = (connectionString: string) => {
  const p = new pg.Pool({ connectionString, max: 5 });
  // Neon closes idle connections. Without a listener that would end the process.
  p.on("error", (e) => console.error("idle database connection:", e.message));
  return p;
};

// Not exported: withWorkspace is the only way to shop data.
const shopDb = drizzle(pool(env.DATABASE_URL), { schema });

/** Sign-in tables only. This role has no rights on shop data. */
export const authDb = drizzle(pool(env.AUTH_DATABASE_URL), {
  schema: authSchema,
});

export type Tx = Parameters<Parameters<typeof shopDb.transaction>[0]>[0];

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
  return shopDb.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.workspace_id', ${workspaceId}, true)`,
    );
    return fn(tx);
  });
}
