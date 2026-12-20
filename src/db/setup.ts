import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

async function asOwner<T>(url: string, fn: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Creates the two login roles the app uses, or updates their passwords. */
export function ensureRoles(
  ownerUrl: string,
  passwords: { app: string; auth: string },
): Promise<void> {
  return asOwner(ownerUrl, async (client) => {
    for (const [role, password] of [
      ["shepley_app", passwords.app],
      ["shepley_auth", passwords.auth],
    ]) {
      const { rowCount } = await client.query(
        "select 1 from pg_roles where rolname = $1",
        [role],
      );
      await client.query(
        `${rowCount ? "alter" : "create"} role ${role} login password ${client.escapeLiteral(password)}`,
      );
    }
    const { rows } = await client.query(
      `select rolname from pg_roles
       where rolname in ('shepley_app', 'shepley_auth') and (rolsuper or rolbypassrls)`,
    );
    if (rows.length)
      throw new Error(
        `${rows.map((r) => r.rolname).join(", ")} can bypass row-level security`,
      );
  });
}

export function runMigrations(ownerUrl: string): Promise<void> {
  return asOwner(ownerUrl, (client) =>
    migrate(drizzle(client), { migrationsFolder: "drizzle" }),
  );
}
