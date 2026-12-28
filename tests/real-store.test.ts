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
const NOT_ONE =
  "SHOPIFY_TEST_STORE is not one of the stores in SHOPIFY_APPS. Write the same address in both, in small letters and without https://.";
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
      `${name} is not set. Set it in .env.local, as .env.example says.`,
    );
  for (const [changed, why] of [
    [{ SHOPIFY_TEST_STORE: "other-store.myshopify.com" }, NOT_ONE],
    // What every object has is no store.
    [{ SHOPIFY_TEST_STORE: "toString" }, NOT_ONE],
    [
      { SHOPIFY_APPS: "{example-store" },
      "SHOPIFY_APPS can't be read. Write it on one line, in the form that .env.example shows.",
    ],
  ] as const)
    expect(whyNoStore({ ...all, ...changed })).toBe(why);
});

test("a store that has no app in the settings is asked nothing", async () => {
  process.env.SHOPIFY_TEST_STORE = "other-store.myshopify.com";
  await expect(run()).rejects.toThrow(NOT_ONE);
  expect(shopify.of("other-store.myshopify.com").calls).toEqual([]);
});

test("a store that sells is asked what kind it is, and nothing else", async () => {
  it.development = false;
  await expect(run()).rejects.toThrow(
    "Shopify does not call this a development store, and nothing else was asked. Make one in Shopify's Dev Dashboard, and put its address in SHOPIFY_TEST_STORE and its app in SHOPIFY_APPS. If it is one, the query Kind in tests/helpers/real-store.ts has to change.",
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
    "Customers with an address: 1 of 2.",
    "Sender: asked 1 time, and every answer has the form. Shopify counts 14 for one at most, and charged 6.",
    "OneOrder: asked 3 times, and every answer has the form. Shopify counts 14 for one at most, and charged 6.",
    "Orders: 3. Shepley can work on 1.",
    "Reasons why not: edited 2, returning 1.",
  ]);
});

test("an answer of another form says where, and not what is in it", async () => {
  it.orders = [{ ...orderAtShopify(1007), sourceName: 12_345 } as never];
  await expect(run()).rejects.toThrow(
    "An answer had another form. The lines above say where. Change src/shopify/queries.ts before a shop connects.",
  );
  expect(lines).toContain("OneOrder: order.sourceName: invalid_type");
  secretFree();
});

test("without an order that can be found it says how many addresses there are, and what to do", async () => {
  it.customers = [{ email: "mara@example.com" }, { email: null }];
  await expect(run()).rejects.toThrow(
    "The customers with an address have no order from the last 60 days, so the largest query was not tried. Place a test order for one of them and run this again. Only the first ten customers are looked at.",
  );
  expect(lines).toContain("Customers with an address: 1 of 2.");
});

test("without an address it does not send anybody to place an order", async () => {
  it.customers = [{ email: null }, { email: null }];
  it.orders = [orderAtShopify(1007)];
  await expect(run()).rejects.toThrow(
    "Shopify shows no email address for any of the first ten customers, so no order was looked for. Give one of them an address in Shopify, and let the app read protected customer data, with names and email addresses. Then run this again.",
  );
  expect(lines).toContain("Customers with an address: 0 of 2.");
  secretFree();
});

test("each other refusal says what to do next too", async () => {
  const why = () =>
    run().then(
      () => "",
      (e: Error) => e.message,
    );
  it.next = [400];
  expect(await why()).toBe(
    "Shopify gave no token. It answered 400. Check the client id and secret in SHOPIFY_APPS, and that the app is installed in this store and belongs to the same organisation.",
  );
  it.next = ["lost"];
  expect(await why()).toBe(
    "The connection to Shopify failed. Check the connection of this computer and run this again.",
  );
  it.next = ["yes", "yes", 500];
  expect(await why()).toBe(
    "Probe: Shopify answered 500. Run this again in a few minutes.",
  );
  it.denied = ["customers"];
  expect(await why()).toBe(
    "Probe: Shopify refused: ACCESS_DENIED. Give the app write_orders, read_customers and read_products, and access to protected customer data. Install it again, and run this again.",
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
