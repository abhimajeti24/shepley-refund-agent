import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, expect, test, vi } from "vitest";
import { ensureRole } from "@/db/setup";

const ownerUrl = process.env.DATABASE_URL_OWNER as string;
// Its own role: changing the real ones would lock out tests running right now.
const role = `shepley_tmp_${randomBytes(6).toString("hex")}`;
const first = randomBytes(24).toString("base64url");
const second = `${randomBytes(24).toString("base64url")}%/@`;
const owner = new pg.Client({ connectionString: ownerUrl });

async function login(password: string) {
  const url = new URL(ownerUrl);
  url.username = role;
  url.password = encodeURIComponent(password);
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  const { rows } = await client.query("select current_user as me");
  await client.end();
  return rows[0].me;
}

afterAll(async () => {
  await owner.query(`drop role if exists ${role}`);
  await owner.end();
});

test("a role is created, left alone while its password works, and updated when it does not", async () => {
  await owner.connect();
  await ensureRole(owner, ownerUrl, role, first);
  expect(await login(first)).toBe(role);

  // Setting the same password again makes a new salt, and a login that is
  // halfway through at that moment is refused.
  const query = vi.spyOn(owner, "query");
  await ensureRole(owner, ownerUrl, role, first);
  const changes = query.mock.calls.filter(([q]) => /^alter role/.test(`${q}`));
  expect(changes).toEqual([]);
  query.mockRestore();

  await ensureRole(owner, ownerUrl, role, second);
  expect(await login(second)).toBe(role);
  await expect(login(first)).rejects.toThrow();
});
