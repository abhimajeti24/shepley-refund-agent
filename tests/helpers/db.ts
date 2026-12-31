import { randomUUID } from "node:crypto";
import pg from "pg";

/** Connects as the owner, which is not limited by row-level security. */
export const owner = new pg.Pool({
  connectionString: process.env.DATABASE_URL_OWNER,
  max: 2,
});

/** A workspace row and nothing else. Tests that need people use helpers/auth.ts. */
export async function bareWorkspace(): Promise<string> {
  const id = `ws_${randomUUID()}`;
  await owner.query(
    "insert into auth.organization (id, name, slug, created_at) values ($1, $1, $1, now())",
    [id],
  );
  return id;
}

/** Gives the workspace the row of a store in this state, or puts it into it. */
export async function storeIn(
  workspaceId: string,
  state: "new" | "connected" | "lost" | "removed" = "connected",
) {
  await owner.query(
    `insert into stores (workspace_id, address, connected_at, lost_at, removed_at)
     values ($1, $2, $3, $4, $5)
     on conflict (workspace_id) do update set connected_at = excluded.connected_at,
       lost_at = excluded.lost_at, removed_at = excluded.removed_at`,
    [
      workspaceId,
      `example-store-${randomUUID()}.myshopify.com`,
      state === "new" ? null : new Date(),
      state === "lost" ? new Date() : null,
      state === "removed" ? new Date() : null,
    ],
  );
}
