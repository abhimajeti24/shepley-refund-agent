import { beforeEach, describe, expect, test, vi } from "vitest";
import { refundAtShopify, WORDS } from "../e2e/shopify-stand-in";
import { amount, orderAtShopify } from "./helpers/shopify";
import { fromShell, whyNoStore } from "./test-env";

// What pnpm test:shopify does with a real store, tried on the stand-in: that it
// stops where it must, and that nothing it prints is about a person.

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
const { reasonIn, tryStore } = await import("./helpers/real-store");
const { misfits } = await import("@/shopify/order");

const free = Object.keys(shopify.apps);
let it: ReturnType<typeof shopify.of>;
let address: string;
let lines: string[];
const NOT_ONE =
  "SHOPIFY_TEST_STORE is not one of the stores in SHOPIFY_APPS. Write the same address in both, in small letters and without https://.";
const run = () => tryStore((line) => lines.push(line), 1);
beforeEach(() => {
  delete process.env.SHOPIFY_TEST_WRITES;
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
    "Kind (what kind of store it is): asked 1 time, and every answer is as Shepley expects. Shopify counts 14 points for one at most, of the 1,000 it allows, and charged 6.",
    "Probe (what the store lets Shepley see): asked 1 time, and every answer is as Shepley expects. Shopify counts 14 points for one at most, of the 1,000 it allows, and charged 6.",
    "Customers with an address: 1 of 2.",
    "Sender (a customer and which orders they have): asked 1 time, and every answer is as Shepley expects. Shopify counts 14 points for one at most, of the 1,000 it allows, and charged 6.",
    "OneOrder (one order in full): asked 3 times, and every answer is as Shepley expects. Shopify counts 14 points for one at most, of the 1,000 it allows, and charged 6.",
    "Orders: 3. Shepley can work on 1.",
    "Why not, for 2 of them: The order was edited after it was placed. (edited)",
    "Why not, for 1 of them: A return is under way for the order. (returning)",
    "Every question above works with this store. Being told that the app was removed is tried only when a store connects.",
  ]);
});

test("an answer of another form says where, and not what is in it", async () => {
  it.orders = [{ ...orderAtShopify(1007), sourceName: 12_345 } as never];
  await expect(run()).rejects.toThrow(
    "An answer was not as Shepley expects. The lines above say where. Running this again does not help. The code has to change, in src/shopify/queries.ts, before a shop connects.",
  );
  expect(lines).toContain(
    "OneOrder: Shopify's answer is not as Shepley expects at order.sourceName (invalid_type).",
  );
  secretFree();
});

test("orders that nobody paid at the checkout: it says why, and that it is no fault", async () => {
  const order = orderAtShopify(1007);
  for (const payment of order.transactions) payment.manualPaymentGateway = true;
  it.orders = [order];
  await run();
  expect(lines.slice(-4)).toEqual([
    "Orders: 1. Shepley can work on 0.",
    "Why not, for 1 of them: The order wasn't paid online. (not_online)",
    "That is no fault. To see an order that Shepley can work on, place one at the store's checkout, pay there with Shopify's test payment, and run this again.",
    "Every question above works with this store. Being told that the app was removed is tried only when a store connects.",
  ]);
  secretFree();
});

test("each reason is a sentence of its own, without a number", () => {
  for (const reason of misfits) {
    const said = reasonIn(reason);
    expect(said).toMatch(/^[A-Z][^\d]*\.$/);
    expect(said).toMatch(/\bthe order\b/i);
  }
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
  const CHANGE = (file: string) =>
    `Running this again does not help. The question itself has to change, in ${file}, before a shop connects.`;
  const code = (code: string) =>
    Response.json({ errors: [{ message: "m", extensions: { code } }] });
  /** Shopify answers this to the question after `before` others. */
  const answered = async (before: number, answer: Response) => {
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (...given) =>
      asked++ === before ? Promise.resolve(answer) : real(...given);
    const said = await why();
    globalThis.fetch = real;
    return said;
  };
  it.next = [];
  for (const no of ["undefinedField", "MAX_COST_EXCEEDED"])
    expect(await answered(2, code(no))).toBe(
      `Probe: Shopify refused: ${no}. ${CHANGE("src/shopify/queries.ts")}`,
    );
  expect(await answered(1, code("undefinedField"))).toBe(
    `Kind: Shopify refused: undefinedField. ${CHANGE("tests/helpers/real-store.ts")}`,
  );
  // Shopify's own trouble passes.
  expect(await answered(2, code("INTERNAL_SERVER_ERROR"))).toBe(
    "Probe: Shopify refused: INTERNAL_SERVER_ERROR. Run this again in a few minutes.",
  );
  // So do too many questions.
  expect(await answered(2, new Response("{}", { status: 429 }))).toBe(
    "Probe: Shopify answered 429. Run this again in a few minutes.",
  );
  it.next = ["yes", "yes", "lost"];
  expect(await why()).toBe(
    "Probe: The connection to Shopify failed. Check the connection of this computer and run this again.",
  );
  it.next = [];
  expect(await answered(2, Response.json("made up"))).toBe(
    `Probe: Shopify sent an answer of another form. ${CHANGE("src/shopify/queries.ts")}`,
  );
  for (const status of [401, 402, 403, 404, 423])
    expect(await answered(2, new Response("{}", { status }))).toBe(
      `Probe: Shopify answered ${status}. Open the store in Shopify. If it opens there and the app is still installed, run this again.`,
    );
  it.next = ["yes", "yes", "lost"];
  expect(await why()).toBe(
    "Probe: The connection to Shopify failed. Check the connection of this computer and run this again.",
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

describe("the two steps that write", () => {
  const why = () =>
    run().then(
      () => "",
      (e: Error) => e.message,
    );
  const written = () => it.calls.filter((c) => /^(Refund|Cancel)$/.test(c));
  /** One that has not been sent. */
  const unsent = (number: number) => {
    const order = { ...orderAtShopify(number), fulfillments: [] as never[] };
    for (const line of order.lineItems.nodes)
      line.unfulfilledQuantity = line.quantity;
    return order;
  };
  /** Runs this right before the store is asked a question for the nth time. */
  function before(name: string, change: () => void, nth = 1) {
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (...given) => {
      const body = String(given[1]?.body);
      if (body.includes(` ${name}(`) && ++asked === nth) change();
      return real(...given);
    };
    return () => {
      globalThis.fetch = real;
    };
  }
  const none = () => {
    expect(written()).toEqual([]);
    expect(it.refunds).toEqual([]);
    expect(it.cancels).toEqual([]);
  };
  const NEEDS =
    "Nothing was written. This needs two orders of the last 60 days that were paid at the store's checkout with Shopify's test payment, and that nobody refunded or cancelled. One of them must not have been sent.";

  beforeEach(() => {
    process.env.SHOPIFY_TEST_WRITES = "on";
    it.orders = [orderAtShopify(1007), unsent(1008)];
  });

  test("without the switch it only reads, whatever is there", async () => {
    for (const off of [undefined, ""]) {
      if (off === undefined) delete process.env.SHOPIFY_TEST_WRITES;
      else process.env.SHOPIFY_TEST_WRITES = off;
      await run();
      none();
      expect(it.calls).not.toContain("Tested");
    }
  });

  test.each([
    "yes",
    "1",
    "true",
    "ON",
    "off",
  ])("a switch that says %s asks nothing", async (said) => {
    process.env.SHOPIFY_TEST_WRITES = said;
    expect(await why()).toBe(
      "SHOPIFY_TEST_WRITES is not on, and not empty either. Nothing was asked.",
    );
    expect(it.calls).toEqual([]);
  });

  test("only the shell turns it on, never the settings", () => {
    const load = () => {
      process.env.SHOPIFY_TEST_WRITES ??= "on";
    };
    delete process.env.SHOPIFY_TEST_WRITES;
    fromShell(load);
    expect(process.env.SHOPIFY_TEST_WRITES).toBe("");
    process.env.SHOPIFY_TEST_WRITES = "on";
    fromShell(load);
    expect(process.env.SHOPIFY_TEST_WRITES).toBe("on");
  });

  test("a store that sells is asked what kind it is, and nothing else", async () => {
    it.development = false;
    expect(await why()).toContain(
      "Shopify does not call this a development store, and nothing else was asked.",
    );
    expect(it.calls).toEqual(["credentials", "Kind"]);
  });

  test("another store that answers is asked nothing else", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (...given) =>
      String(given[1]?.body).includes("query Kind")
        ? Promise.resolve(
            Response.json({
              data: {
                shop: {
                  myshopifyDomain: "other-store.myshopify.com",
                  plan: { partnerDevelopment: true },
                },
              },
            }),
          )
        : real(...given);
    const said = await why();
    globalThis.fetch = real;
    expect(said).toBe(
      "The store that answered is not the one in SHOPIFY_TEST_STORE, and nothing else was asked.",
    );
    expect(it.calls).toEqual(["credentials"]);
  });

  test("an answer of another form while it reads: nothing is written", async () => {
    it.orders.push({ ...orderAtShopify(1009), sourceName: 12_345 } as never);
    expect(await why()).toContain("An answer was not as Shepley expects.");
    none();
  });

  test.each<[string, () => { id: string }[], string]>([
    [
      "both",
      () => [{ ...orderAtShopify(1007), edited: true }],
      "Both are missing.",
    ],
    [
      "the one to refund",
      () => [unsent(1007)],
      "The one to cancel is there. The one to refund is missing.",
    ],
    [
      "the one to cancel, where there is one",
      () => [orderAtShopify(1007)],
      "The one to refund is there. The one to cancel is missing.",
    ],
    [
      "the one to cancel, where all were sent",
      () => [orderAtShopify(1007), orderAtShopify(1008)],
      "The one to refund is there. The one to cancel is missing.",
    ],
  ])("what is missing is said, and nothing is written: %s", async (_, orders, missing) => {
    it.orders = orders();
    expect(await why()).toBe(`${NEEDS} ${missing}`);
    none();
  });

  const paid = (order: ReturnType<typeof unsent>, change: object) =>
    Object.assign(order.transactions[2], change);
  test.each<[string, (order: ReturnType<typeof unsent>) => unknown]>([
    ["paid by hand", (o) => paid(o, { manualPaymentGateway: true })],
    ["paid for real", (o) => Object.assign(o, { test: false })],
    ["with a payment that was no test", (o) => paid(o, { test: false })],
    [
      "refunded in part",
      (o) =>
        Object.assign(o, {
          totalRefundedSet: amount("5.00"),
          displayFinancialStatus: "PARTIALLY_REFUNDED",
        }),
    ],
    [
      "refunded a moment ago, which its total does not show",
      (o) => o.refunds.push(refundAtShopify(1, "5.00")),
    ],
    [
      "cancelled and refunded",
      (o) =>
        Object.assign(o, {
          cancelledAt: "2026-12-12T09:00:00Z",
          totalRefundedSet: amount("148.86"),
          displayFinancialStatus: "REFUNDED",
        }),
    ],
    ["edited", (o) => Object.assign(o, { edited: true })],
  ])("an order is never taken: %s", async (_, change) => {
    const other = unsent(1008);
    change(other);
    it.orders = [orderAtShopify(1007), other];
    expect(await why()).toBe(
      `${NEEDS} The one to refund is there. The one to cancel is missing.`,
    );
    none();
    // Nor for the refund.
    it.orders = [other, unsent(1009)];
    expect(await why()).toBe(
      `${NEEDS} The one to cancel is there. The one to refund is missing.`,
    );
    none();
  });

  test("the order to refund has no single payment by then: nothing is written", async () => {
    const [order] = it.orders as ReturnType<typeof orderAtShopify>[];
    const undo = before("Payment", () => {
      order.transactions.push({ ...order.transactions[2] });
    });
    expect(await why()).toBe(
      "Shopify shows no single payment for order 1007. Nothing was written.",
    );
    undo();
    none();
  });

  test("the order to cancel was sent by then: nothing is written, not even the refund", async () => {
    const [, order] = it.orders as ReturnType<typeof orderAtShopify>[];
    const undo = before("Cancellation", () => {
      order.fulfillments = orderAtShopify(1008).fulfillments;
    });
    expect(await why()).toBe(
      "Order 1008 can't be cancelled now. A parcel of this order had gone out before this did. Nothing was written.",
    );
    undo();
    none();
  });

  test("it refunds one item, cancels another order, and says what it saw and what is left", async () => {
    await run();
    expect(it.calls.slice(6)).toEqual([
      "Tested",
      "Tested",
      "Payment",
      "Cancellation",
      "Refund",
      "Acted",
      "Acted",
      "Acted",
      "Refund",
      "Acted",
      "Cancel",
      "Cancellation",
      "Cancellation",
      "Cancellation",
      "OneOrder",
    ]);
    // The same request twice, for one tent of the order that was sent.
    const [first, second] = it.refunds;
    expect(second).toEqual(first);
    expect(first).toMatchObject({
      orderId: "gid://shopify/Order/100700",
      notify: false,
      note: expect.stringMatching(/^Shepley exe_[\da-f-]{36}$/),
      refundLineItems: [
        { lineItemId: "gid://shopify/LineItem/100701", quantity: 1 },
      ],
      transactions: [{ amount: "97.20", kind: "REFUND" }],
    });
    expect(it.cancels).toEqual([
      expect.objectContaining({ id: "gid://shopify/Order/100800" }),
    ]);
    const [refunded, cancelled] = it.orders as ReturnType<
      typeof orderAtShopify
    >[];
    expect(refunded.refunds).toHaveLength(1);
    expect(refunded.cancelledAt).toBeNull();
    expect(cancelled.cancelledAt).not.toBeNull();
    const said = lines
      .slice(-11)
      .map((l) => l.replace(/-?\d+\.\d seconds/, "N seconds"));
    expect(said).toEqual([
      "Now it writes. It refunds one item of order 1007, for 97.20 USD, and cancels order 1008, for 148.86 USD.",
      "The refund, N seconds after the request: there, and its money went back.",
      "The refund, N seconds after the request: there, and its money went back.",
      "The note on the refund came back exactly as it was sent.",
      "Shopify's time of the refund minus our time of the request: N seconds.",
      "The same request with the same key again: Shopify gave the same refund. The order has 1 refund now.",
      "The cancellation, N seconds after the request: there, and its money went back.",
      "The cancellation, N seconds after the request: there, and its money went back.",
      "The note on the cancellation came back exactly as it was sent.",
      "The total of the order stayed at 148.86 after the cancellation.",
      "Left behind in the store: order 1007 with one item refunded, and order 1008 cancelled and refunded. Both hold a note of Shepley. Shopify was told to write to no customer. The next run needs two other orders.",
    ]);
    quiet();
  });

  test("what comes late is followed until it is there", async () => {
    it.late = 3;
    await run();
    const seen = (what: string) =>
      lines
        .filter((l) => l.startsWith(`${what}, `))
        .map((l) => l.replace(/.*request: /, ""));
    expect(seen("The refund")).toEqual([
      "not there yet.",
      "not there yet.",
      "there, and its money went back.",
    ]);
  });

  test("money that stays on its way is said, and fails at the end", async () => {
    it.payments = "PENDING";
    expect(await why()).toBe(
      "The refund of order 1007 was not done after 12 looks. Order 1007 may have one item refunded now. Look at it in Shopify.",
    );
    expect(lines.join("\n")).toContain("there, with its money on the way.");
    expect(it.cancels).toEqual([]);
  });

  test("Shopify that does not know the key again: another refund is named", async () => {
    const [order] = it.orders as ReturnType<typeof orderAtShopify>[];
    order.lineItems.nodes.reverse();
    const undo = before(
      "Refund",
      () => {
        it.keys = {};
      },
      2,
    );
    await run();
    undo();
    expect(lines).toContain(
      "The same request with the same key again: Shopify made another refund. The order has 2 refunds now.",
    );
    expect(lines.at(-1)).toContain("order 1007 with 2 refunds");
  });

  test("a key that Shopify refuses the second time", async () => {
    it.on.Refund = ["yes", "refused"];
    const undo = before(
      "Refund",
      () => {
        it.keys = {};
      },
      2,
    );
    await run();
    undo();
    expect(lines).toContain(
      "The same request with the same key again: Shopify refused it. The order has 1 refund now.",
    );
    quiet();
  });

  test("a note that comes back changed is said", async () => {
    const [order] = it.orders as ReturnType<typeof orderAtShopify>[];
    const undo = before("Acted", () => {
      order.refunds[0].note += " ";
    });
    expect(await why()).toContain("was not done after 12 looks");
    undo();
    expect(lines).toContain(
      "The note on the refund did not come back as it was sent. So Shepley cannot find its own refund.",
    );
  });

  test("a refusal, a lost answer: nothing more is written, and it says where to look", async () => {
    const LOOK =
      "Order 1007 may have one item refunded now. Look at it in Shopify.";
    it.on.Refund = ["refused"];
    expect(await why()).toBe(
      `Shopify refused the refund. Its words are not shown here. ${LOOK}`,
    );
    it.on.Refund = ["lost"];
    expect(await why()).toBe(`The connection to Shopify failed. ${LOOK}`);
    // The same request again, and nobody knows what became of that one.
    for (const gone of ["lost", "unheard"] as const) {
      it.orders = [orderAtShopify(1007), unsent(1008)];
      it.on.Refund = ["yes", gone];
      expect(await why()).toBe(
        "The connection to Shopify failed. Order 1007 has one item refunded, and a second one may be refunded now. Look at it in Shopify.",
      );
    }
    expect(it.cancels).toEqual([]);
    it.orders = [orderAtShopify(1007), unsent(1008)];
    it.on = { Cancel: ["refused"] };
    expect(await why()).toBe(
      "Shopify refused the cancellation. Its words are not shown here. Order 1007 has one item refunded, and order 1008 may be cancelled now. Look at both in Shopify.",
    );
    quiet();
  });

  /** Order numbers are said here. Nothing else of Shopify's is. */
  function quiet() {
    const all = lines.join("\n");
    expect(all).not.toMatch(
      /shp|Mara|@|4242|12345|Scar tent|Wool|example|exe_/i,
    );
    expect(all).not.toContain(address);
    expect(all).not.toContain(WORDS);
  }
});
