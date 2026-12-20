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
