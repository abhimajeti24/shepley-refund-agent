import { inspect } from "node:util";
import { expect, test } from "vitest";
import { owner } from "./helpers/db";

test("a connection that a failing test prints shows no password", async () => {
  const client = await owner.connect();
  client.release();
  const printed =
    JSON.stringify({ client, owner }) +
    inspect({ client, owner }, { depth: 9 });
  const { password } = new URL(process.env.DATABASE_URL_OWNER as string);
  // Asked as yes or no: a failure here must not print it either.
  expect(printed.includes("a Postgres connection")).toBe(true);
  expect(printed.includes(password)).toBe(false);
  expect(printed.includes("postgres://")).toBe(false);
  expect(printed.includes("postgresql://")).toBe(false);
});

test("no test here has a key of Razorpay's or Shopify's, whatever .env.local holds", () => {
  // Only names: a failure must not print a value.
  const names = Object.keys(process.env);
  expect(names.filter((name) => /^(RAZORPAY|SHOPIFY)_/.test(name))).toEqual([]);
});
