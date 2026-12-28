import { beforeEach, expect, test, vi } from "vitest";
import { orderAtShopify } from "./helpers/shopify";
import { whyNoStore } from "./test-env";

// What pnpm test:shopify does with a real store, tried on the stand-in: that it
// stops where it must, and that nothing it prints is about a person.

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
const { tryStore } = await import("./helpers/real-store");

const free = Object.keys(shopify.apps);
let it: ReturnType<typeof shopify.of>;
let address: string;
let lines: string[];
const run = () => tryStore((line) => lines.push(line));
beforeEach(() => {
  address = free.pop() as string;
  process.env.SHOPIFY_TEST_STORE = address;
  it = shopify.of(address);
  lines = [];
});

test("without a setting it says which one, and names no store", () => {
  const all = {
    SHOPIFY_TEST_STORE: "example-store.myshopify.com",
    SHOPIFY_APPS: '{"example-store.myshopify.com":{"id":"a","secret":"b"}}',
    SHOPIFY_TOKEN_KEY: "5a".repeat(32),
  } as unknown as NodeJS.ProcessEnv;
  expect(whyNoStore(all)).toBeNull();
  for (const name of Object.keys(all))
    expect(whyNoStore({ ...all, [name]: "" })).toBe(
      `${name} is not set. See .env.example.`,
    );
  for (const [changed, why] of [
    [
      { SHOPIFY_TEST_STORE: "other-store.myshopify.com" },
      "SHOPIFY_TEST_STORE is not one of the stores in SHOPIFY_APPS.",
    ],
    // What every object has is no store.
    [
      { SHOPIFY_TEST_STORE: "toString" },
      "SHOPIFY_TEST_STORE is not one of the stores in SHOPIFY_APPS.",
    ],
    [
      { SHOPIFY_APPS: "{example-store" },
      "SHOPIFY_APPS can't be read. See .env.example.",
    ],
  ] as const)
    expect(whyNoStore({ ...all, ...changed })).toBe(why);
});

test("a store that has no app in the settings is asked nothing", async () => {
  process.env.SHOPIFY_TEST_STORE = "other-store.myshopify.com";
  await expect(run()).rejects.toThrow(
    "SHOPIFY_TEST_STORE is not one of the stores in SHOPIFY_APPS.",
  );
  expect(shopify.of("other-store.myshopify.com").calls).toEqual([]);
});

test("a store that sells is asked what kind it is, and nothing else", async () => {
  it.development = false;
  await expect(run()).rejects.toThrow(
    "This is no development store. Nothing else was asked.",
  );
  expect(it.calls).toEqual(["credentials", "Kind"]);
  expect(lines).toEqual([]);
});

test("it asks what the app asks, and prints costs, counts and reasons only", async () => {
  it.customers = [
    { email: "mara@example.com", name: "Mara Example" },
    { email: null },
  ];
  it.orders = [
    orderAtShopify(1007),
    { ...orderAtShopify(1008), edited: true },
    { ...orderAtShopify(1009), edited: true, returnStatus: "IN_PROGRESS" },
  ];
  await run();
  expect(it.calls).toEqual([
    "credentials",
    "Kind",
    "Probe",
    "Sender",
    "OneOrder",
    "OneOrder",
    "OneOrder",
  ]);
  expect(lines).toEqual([
    "Kind: asked 1 time, and every answer has the form. Shopify counts 14 for one at most, and charged 6.",
    "Probe: asked 1 time, and every answer has the form. Shopify counts 14 for one at most, and charged 6.",
    "Sender: asked 1 time, and every answer has the form. Shopify counts 14 for one at most, and charged 6.",
    "OneOrder: asked 3 times, and every answer has the form. Shopify counts 14 for one at most, and charged 6.",
    "Customers with an address: 1 of 2.",
    "Orders: 3. Shepley can work on 1.",
    "Reasons why not: edited 2, returning 1.",
  ]);
});

test("an answer of another form says where, and not what is in it", async () => {
  it.orders = [{ ...orderAtShopify(1007), sourceName: 12_345 } as never];
  await expect(run()).rejects.toThrow("An answer had another form.");
  expect(lines).toContain("OneOrder: order.sourceName: invalid_type");
  secretFree();
});

test("a store without an order says so, as nothing was tried then", async () => {
  await expect(run()).rejects.toThrow(
    "No order was found, so the largest query was not tried. Place a test order in the store and run this again.",
  );
});

/** Nothing that was printed holds a word of Shopify's about anyone. */
function secretFree(more = "") {
  const all = lines.join("\n") + more;
  expect(all).not.toMatch(/shp|Mara|@|100\d|4242|12345|Scar tent|example/i);
  expect(all).not.toContain(address);
}

test("whatever goes wrong, no line and no error is about a person or holds a token", async () => {
  it.orders = [orderAtShopify(1007)];
  await run();
  secretFree();
  // Each call in turn answers with an error of Shopify's, or not at all.
  const calls = ["credentials", "Kind", "Probe", "Sender", "OneOrder"];
  for (const answer of ["refused", "lost", 400, 401, 500] as const)
    for (const [before, name] of calls.entries()) {
      // The stand-in has this no for queries only.
      if (answer === "refused" && name === "credentials") continue;
      it.next = [...Array(before).fill("yes"), answer];
      const failed: Error = await run().then(
        () => {
          throw new Error(`went through: ${answer} for ${name}`);
        },
        (e) => e,
      );
      expect(failed.message).toMatch(/Shopify/);
      secretFree(`${failed.message} ${failed.cause}`);
      it.next = [];
    }
});

test("it leaves fetch as it was", async () => {
  const before = globalThis.fetch;
  await run().catch(() => {});
  expect(globalThis.fetch).toBe(before);
});
