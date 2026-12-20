import pg from "pg";
import { ensureRoles, runMigrations } from "../src/db/setup.ts";
import { passwordOf, withDatabase } from "../src/db/url.ts";

const need = (name: string) => process.env[name] as string;

/** Builds the database that pointAtTestDatabase named. `fresh` drops the old one first. */
export async function buildDatabase({ fresh }: { fresh: boolean }) {
  const ownerUrl = need("DATABASE_URL_OWNER");
  const server = new pg.Client({
    connectionString: withDatabase(ownerUrl, "postgres"),
  });
  await server.connect();
  const database = new URL(ownerUrl).pathname.slice(1);
  const name = server.escapeIdentifier(database);
  if (fresh) await server.query(`drop database if exists ${name} with (force)`);
  const { rowCount } = await server.query(
    "select from pg_database where datname = $1",
    [database],
  );
  if (!rowCount) await server.query(`create database ${name}`);
  // Roles belong to the whole server, so test runs side by side take turns here.
  await server.query("select pg_advisory_lock(10482)");
  await ensureRoles(ownerUrl, {
    app: passwordOf(need("DATABASE_URL")),
    auth: passwordOf(need("AUTH_DATABASE_URL")),
  });
  await server.end();
  await runMigrations(ownerUrl);
}

/** vitest.config.ts already points every URL at the test database. */
export default () => buildDatabase({ fresh: true });
