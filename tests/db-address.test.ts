import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { isWhole } from "@/db/url";
import { broken } from "./helpers/addresses";

const WHOLE = "postgresql://u:MADEUP@h.invalid/db";
const NAMES = ["DATABASE_URL", "AUTH_DATABASE_URL", "DATABASE_URL_OWNER"];

/**
 * Runs `pnpm db:migrate`, without pnpm. All three addresses are always set:
 * the script takes what is missing from .env.local, and that is a real database.
 */
const migrate = (addresses: Record<string, string> = {}) =>
  new Promise<{ code: unknown; said: string }>((done) => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    const [, ...given] = scripts["db:migrate"].split(" ");
    const env = {
      ...process.env,
      ...Object.fromEntries(NAMES.map((name) => [name, WHOLE])),
      ...addresses,
    };
    execFile(process.execPath, given, { env }, (e, out, err) =>
      done({ code: e ? e.code : 0, said: out + err }),
    );
  });
const refusal = (...names: string[]) => ({
  code: 1,
  said: `db:migrate: Not a whole address: ${names.join(", ")}. See .env.example. Nothing was changed.\n`,
});

test.each(
  broken,
)("db:migrate says nothing of an address it cannot use: %s", async (address) =>
  expect(await migrate({ DATABASE_URL_OWNER: address })).toEqual(
    refusal("DATABASE_URL_OWNER"),
  ));

test("db:migrate names each setting that is broken", async () => {
  const [address] = broken;
  for (const name of NAMES)
    expect(await migrate({ [name]: address })).toEqual(refusal(name));
  expect(
    await migrate(Object.fromEntries(NAMES.map((name) => [name, address]))),
  ).toEqual(refusal(...NAMES));
});

test("db:migrate says why it got no connection, in one line without the password", async () => {
  const { code, said } = await migrate();
  expect(said).toMatch(/^db:migrate: getaddrinfo \w+ h\.invalid\n$/);
  expect(code).toBe(1);
});

/** Every database address in this file, by the name of its setting. */
const addressesIn = (file: string) =>
  [
    ...readFileSync(file, "utf8").matchAll(
      /^\s*(?:DATABASE_URL|AUTH_DATABASE_URL|DATABASE_URL_OWNER)[=:]\s*(\S+)$/gm,
    ),
  ].map(([, address]) => address);

test("a whole address passes, as Neon gives it, as .env.example has it and as CI uses it", () => {
  const files = [".env.example", ".github/workflows/ci.yml"].map(addressesIn);
  for (const found of files) expect(found).toHaveLength(3);
  for (const address of [
    ...files.flat(),
    "postgresql://neondb_owner:made_up@ep-made-up-123.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
    "postgres://shepley_app:made_up@ep-made-up-123-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=verify-full",
    "postgresql://u:p@ep-made-up-123.eu-central-1.aws.neon.tech:5432/neondb?options=endpoint%3Dep-made-up-123",
    "postgresql://u:p@ep-made-up-123.eu-central-1.aws.neon.tech/neondb?options=endpoint=ep-made-up-123",
    // "@", "/", "?", "#", ":" and "%", written as they have to be.
    "postgresql://u:a%40b%2Fc%3Fd%23e%3Af%25@h.invalid/db",
  ])
    expect(isWhole(address), address).toBe(true);
});
