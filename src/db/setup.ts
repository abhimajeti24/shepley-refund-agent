import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

/** Runs `fn` on a connection of its own, and closes it. */
export async function withClient<T>(
  url: string,
  fn: (client: pg.Client) => Promise<T>,
) {
  const client = new pg.Client({ connectionString: url });
  // A lost connection fails the query, and comes as an event as well. With
  // nobody listening, that one stops the program, and Node prints all of it.
  let lost: Error | undefined;
  client.on("error", (e) => {
    lost ??= e;
  });
  await client.connect();
  try {
    return await fn(client);
  } catch (e) {
    // A rollback that is tried after it fails too, and would hide the reason.
    throw lost ?? e;
  } finally {
    await client.end();
  }
}

async function canLogIn(ownerUrl: string, role: string, password: string) {
  const url = new URL(ownerUrl);
  url.username = role;
  url.password = encodeURIComponent(password);
  const client = new pg.Client({ connectionString: url.href });
  try {
    await client.connect();
  } catch {
    return false;
  }
  await client.end();
  return true;
}

/**
 * Creates the role, or gives it this password if it has another one. A working
 * password is left alone: setting it again, even to the same value, refuses
 * anyone who is logging in at that moment.
 */
export async function ensureRole(
  owner: pg.Client,
  ownerUrl: string,
  role: string,
  password: string,
) {
  const { rowCount } = await owner.query(
    "select 1 from pg_roles where rolname = $1",
    [role],
  );
  if (rowCount && (await canLogIn(ownerUrl, role, password))) return;
  await owner.query(
    `${rowCount ? "alter" : "create"} role ${role} login password ${owner.escapeLiteral(password)}`,
  );
}

/** Creates the two login roles the app uses, or updates their passwords. */
export function ensureRoles(
  ownerUrl: string,
  passwords: { app: string; auth: string },
): Promise<void> {
  return withClient(ownerUrl, async (client) => {
    for (const [role, password] of [
      ["shepley_app", passwords.app],
      ["shepley_auth", passwords.auth],
    ])
      await ensureRole(client, ownerUrl, role, password);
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
  return withClient(ownerUrl, (client) =>
    migrate(drizzle(client), { migrationsFolder: "drizzle" }),
  );
}
