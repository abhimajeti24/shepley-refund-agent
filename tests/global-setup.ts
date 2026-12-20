import pg from "pg";
import { ensureRoles, runMigrations } from "../src/db/setup.ts";
import { passwordOf, withDatabase } from "../src/db/url.ts";

const need = (name: string) => process.env[name] as string;

/** Builds a fresh test database. vitest.config.ts already points every URL at it. */
export default async function setup() {
  const ownerUrl = need("DATABASE_URL_OWNER");
  const server = new pg.Client({
    connectionString: withDatabase(ownerUrl, "postgres"),
  });
  await server.connect();
  const name = server.escapeIdentifier(new URL(ownerUrl).pathname.slice(1));
  await server.query(`drop database if exists ${name} with (force)`);
  await server.query(`create database ${name}`);
  // Roles belong to the whole server, so test runs side by side take turns here.
  await server.query("select pg_advisory_lock(10482)");
  await ensureRoles(ownerUrl, {
    app: passwordOf(need("DATABASE_URL")),
    auth: passwordOf(need("AUTH_DATABASE_URL")),
  });
  await server.end();
  await runMigrations(ownerUrl);
}
