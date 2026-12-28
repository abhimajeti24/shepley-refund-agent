import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { withClient } from "../../src/db/setup.ts";
import { withDatabase } from "../../src/db/url.ts";

const URLS = ["DATABASE_URL", "AUTH_DATABASE_URL", "DATABASE_URL_OWNER"];

/**
 * A database that no other test sees, with every migration. For what works on
 * all shops there are. With `weakOwner` its tables and functions belong to a
 * role that is no superuser and may not pass over row-level security, as the
 * owner at a host may be: it is made for this and dropped with the database.
 */
export async function ownDatabase({ weakOwner = false } = {}) {
  const name = `shepley_own_${randomUUID().replaceAll("-", "")}`;
  const role = weakOwner ? `${name}_owner` : null;
  const owner = process.env.DATABASE_URL_OWNER as string;
  const drop = () =>
    withClient(withDatabase(owner, "postgres"), async (server) => {
      await server.query(`drop database if exists ${name} with (force)`);
      if (role) await server.query(`drop role if exists ${role}`);
    });
  try {
    await withClient(withDatabase(owner, "postgres"), async (server) => {
      if (role) {
        await server.query(
          `create role ${role} nologin nosuperuser nobypassrls`,
        );
        // So that the tests' own connection may stand in for it, and fill it.
        await server.query(
          `grant ${role} to current_user with inherit true, set true`,
        );
      }
      await server.query(
        `create database ${name}${role ? ` owner ${role}` : ""}`,
      );
    });
    await withClient(withDatabase(owner, name), async (client) => {
      if (role) await client.query(`set role ${role}`);
      await migrate(drizzle(client), { migrationsFolder: "drizzle" });
    });
  } catch (e) {
    await drop();
    throw e;
  }
  const urls = Object.fromEntries(
    URLS.map((url) => [url, withDatabase(process.env[url] as string, name)]),
  );
  return { urls, role, drop };
}
