import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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

test("no file here holds a token or a secret of Shopify's", () => {
  // What is in git, and what would come in with the next commit.
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8", maxBuffer: 1 << 26 },
  )
    .split("\0")
    .filter((file) => file && existsSync(file));
  expect(files.length).toBeGreaterThan(100);
  // Only the names, so that a failure prints no token.
  expect(
    files.filter((file) =>
      /shp(at|ss|rt)_[\da-z]{16}/i.test(readFileSync(file, "latin1")),
    ),
  ).toEqual([]);
});
