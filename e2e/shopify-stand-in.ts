// Stands in for Shopify in the tests: the page to approve on, the tokens, the
// queries the app asks, each by its name, and the message that the app was
// removed. Every store is at /{its address}/ with a state of its own, as the
// tests run side by side. A test in the same process changes what `of` gives.
// A browser test tells it at /told/{address}, and this file is then a program.
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import type { ShopifyOrder } from "../src/shopify/queries";

type Apps = Record<string, { id: string; secret: string }>;

/** Apps of this many made-up stores, in the form of SHOPIFY_APPS. */
export const madeUpApps = (count: number, name = "example-store"): Apps =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `${name}-${i}.myshopify.com`,
      { id: `made-up-app-${i}`, secret: `made-up-secret-${i}` },
    ]),
  );

/**
 * What comes of a call. "lost": it is done, and its answer never arrives.
 * "unheard": the connection breaks before anything is done. "throttled": to be
 * asked again in half a second. "refused": understood, and a no. "both": a refund
 * is made or a cancellation begun, and an error stands beside it. A number is that
 * status with nothing in it.
 */
type Answer =
  | "yes"
  | "lost"
  | "unheard"
  | "throttled"
  | "refused"
  | "both"
  | number;
/** What it is sent to make a refund of. */
type RefundInput = {
  orderId: string;
  note?: string;
  notify?: boolean;
  refundLineItems?: {
    lineItemId: string;
    quantity: number;
    restockType?: string;
  }[];
  transactions?: {
    orderId: string;
    parentId?: string;
    kind: string;
    gateway: string;
    amount: string;
  }[];
};

/** What it is sent to cancel an order, with what stands in the query itself. */
type CancelInput = { id: string; note: string; how: string };
/** An order here. Whoever cancelled it can have left a note. */
type Stored = ShopifyOrder & { cancellation?: { staffNote: string | null } };

export type Told = {
  name: string;
  currency: string;
  /** What it grants, whatever is asked for. */
  granted: string;
  /** With tax inside the prices of its products. */
  taxesIncluded: boolean;
  /** Whether it is a store for trying things out, which sells nothing. */
  development: boolean;
  /** Without an address when Shopify shows none. Shopify keeps them in small letters. */
  customers: { email: string | null; name?: string }[];
  /** In Shopify's form. `email` says whose it is: the first customer's without one. */
  orders: { id: string; processedAt?: string; email?: string }[];
  /** The fields that this app may not read. */
  denied: string[];
  /** While true, every call waits. */
  waits: boolean;
  /** What comes of the next calls, one after another. Then it is "yes". */
  next: Answer[];
  /** The same for the calls of one name, which `next` then does not count. */
  on: { [name: string]: Answer[] };
  /**
   * Calls of these names wait before anything is done, and are done once the
   * name is taken out, also when nobody waits for the answer any more. "Job" is
   * what a cancellation begins: its answer does not wait for that.
   */
  held: string[];
  /** What becomes of the money of the next refunds. */
  payments: string;
  /** So many looks at an order still find it as it was before what was done. */
  late: number;
  /** That order, as it was. */
  before: ShopifyOrder | null;
  /** Every request for a refund, with its key. */
  refunds: (RefundInput & { key: string })[];
  /** Every request to cancel. */
  cancels: CancelInput[];
  /** What it said to each key. Shopify forgets them after 24 hours. */
  keys: { [key: string]: { asked: string; said: object | null } };
  /** The codes and tokens that work now, the newest last. */
  codes: string[];
  access: string[];
  refresh: string[];
  /** Where it sends the message that the app was removed. */
  follower: string | null;
  /** What it was asked, in order. */
  calls: string[];
};

/**
 * A refund in Shopify's form. One of this amount is there from the moment that
 * staff ask for it, whatever became of its payments: a pending or failed one,
 * and one without any, look just like one that arrived.
 */
export const refundAtShopify = (
  id: number,
  amount: string,
  payments: string[] = ["SUCCESS"],
  lines: { lineId: string; quantity: number }[] = [],
  note: string | null = null,
) => ({
  id: `gid://shopify/Refund/${id}`,
  processedAt: "2026-12-12T09:00:00Z",
  note,
  totalRefundedSet: { shopMoney: { amount } },
  transactions: {
    nodes: payments.map((status) => ({
      kind: "REFUND",
      status,
      amountSet: { shopMoney: { amount } },
    })),
  },
  refundLineItems: {
    nodes: lines.map(({ lineId, quantity }) => ({
      quantity,
      lineItem: { id: `gid://shopify/LineItem/${lineId}` },
    })),
  },
});

/** In every answer that says no. None of it may reach a log or an error. */
export const WORDS = "Words of Shopify about mara@example.com";
const SCOPES = "write_orders,read_customers,read_products";
const made = (kind: string) => `${kind}_${randomBytes(16).toString("hex")}`;

type Fields = { [name: string]: Fields };
/** What a query names, with what it names of each. */
function fieldsOf(query: string): Fields {
  const words =
    query.replace(/(@\w+)?\([^()]*\)/g, "").match(/\.\.\. on \w+|\w+|[{}]/g) ??
    [];
  const read = () => {
    const fields: Fields = {};
    let last = "";
    for (let word = words.shift(); word && word !== "}"; word = words.shift()) {
      if (word !== "{") {
        last = word;
        fields[last] = {};
      } else if (last.startsWith("...")) {
        delete fields[last];
        Object.assign(fields, read());
      } else fields[last] = read();
    }
    return fields;
  };
  return read();
}
/** Only that is in an answer of Shopify, so a query that forgets a field is noticed. */
function named(value: unknown, fields: Fields): unknown {
  if (Array.isArray(value)) return value.map((one) => named(one, fields));
  const names = Object.keys(fields);
  if (!value || typeof value !== "object" || !names.length) return value;
  const of = value as Record<string, unknown>;
  return Object.fromEntries(names.map((n) => [n, named(of[n], fields[n])]));
}

/** An order as Shopify shows it by now. */
const shown = (it: Told, id: unknown) =>
  it.late && it.before?.id === id
    ? it.before
    : (it.orders.find((o) => o.id === id) ?? null);
/** Its payments, with the ids that Shopify gives them. */
const paidWith = (order: ShopifyOrder) =>
  order.transactions.map((t, i) => ({
    id: `gid://shopify/OrderTransaction/${order.number * 100 + i}`,
    ...t,
  }));
const inCents = (amount: string) => Math.round(Number(amount) * 100);
let refundsMade = 0;
const noRefund = (message: string) => ({
  refund: null,
  userErrors: [{ field: null, message }],
});
/** Makes a refund as Shopify does, or says why not. Never more than was paid. */
function refunded(it: Told, input: RefundInput) {
  const order = it.orders.find((o) => o.id === input.orderId) as
    | ShopifyOrder
    | undefined;
  if (!order) return noRefund("Order does not exist");
  const { transactions = [], refundLineItems = [] } = input;
  for (const t of transactions) {
    const paid = paidWith(order).find(({ id }) => id === t.parentId);
    if (
      t.kind !== "REFUND" ||
      t.orderId !== order.id ||
      !["SALE", "CAPTURE"].includes(paid?.kind ?? "") ||
      paid?.status !== "SUCCESS" ||
      paid.gateway !== t.gateway
    )
      return noRefund("Transactions must belong to a payment of the order");
  }
  const cents = transactions.reduce((sum, t) => sum + inCents(t.amount), 0);
  const gone = order.refunds.reduce(
    (sum, r) => sum + inCents(r.totalRefundedSet.shopMoney.amount),
    0,
  );
  if (cents > inCents(order.totalPriceSet.shopMoney.amount) - gone)
    return noRefund("Refund amount is greater than what is left to refund");
  for (const { lineItemId, quantity } of refundLineItems) {
    const before = order.refunds
      .flatMap((r) => r.refundLineItems.nodes)
      .filter((l) => l.lineItem.id === lineItemId)
      .reduce((sum, l) => sum + l.quantity, 0);
    const line = order.lineItems.nodes.find((l) => l.id === lineItemId);
    if (!line || quantity > line.quantity - before)
      return noRefund("Quantity cannot refund more items than were purchased");
  }
  if (it.late) it.before = structuredClone(order);
  // Without a transaction it is there all the same, and gives nothing back.
  const made = giveBack(
    order,
    cents,
    transactions.map(() => it.payments),
    refundLineItems.map((l) => ({
      lineId: l.lineItemId.replace(/.*\//, ""),
      quantity: l.quantity,
    })),
    input.note,
  );
  return { refund: { id: made.id }, userErrors: [] };
}
/** Adds a refund to its order. Only money that arrived counts as refunded. */
export function giveBack(
  order: ShopifyOrder,
  cents: number,
  payments: string[],
  lines: { lineId: string; quantity: number }[],
  note: string | null = null,
) {
  const made = refundAtShopify(
    8_000_000 + ++refundsMade,
    (cents / 100).toFixed(2),
    payments,
    lines,
    note,
  );
  made.processedAt = new Date().toISOString();
  order.refunds.push(made);
  if (payments.includes("SUCCESS") && cents) {
    const all = inCents(order.totalRefundedSet.shopMoney.amount) + cents;
    order.totalRefundedSet = { shopMoney: { amount: (all / 100).toFixed(2) } };
    order.displayFinancialStatus =
      all < inCents(order.totalPriceSet.shopMoney.amount)
        ? "PARTIALLY_REFUNDED"
        : "REFUNDED";
  }
  return made;
}

const outThere = (order: ShopifyOrder) =>
  order.fulfillments.some((f) => f.status !== "CANCELLED");
/**
 * Cancels an order as Shopify's job does, and gives back all that is left of what
 * was paid, or nothing. The refund it makes for that has no note that we know of.
 */
export function cancelAtShopify(
  order: ShopifyOrder,
  staffNote: string | null,
  payments: string[] = ["SUCCESS"],
) {
  // Someone else was faster.
  if (order.cancelledAt || outThere(order)) return;
  order.cancelledAt = new Date().toISOString();
  (order as Stored).cancellation = { staffNote };
  const paid = order.transactions
    .filter(
      (t) => ["SALE", "CAPTURE"].includes(t.kind) && t.status === "SUCCESS",
    )
    .reduce((sum, t) => sum + inCents(t.amountSet.shopMoney.amount), 0);
  const left = paid - inCents(order.totalRefundedSet.shopMoney.amount);
  const gone = order.refunds.flatMap((r) => r.refundLineItems.nodes);
  if (left > 0 && payments.length)
    giveBack(
      order,
      left,
      payments,
      order.lineItems.nodes.map((l) => ({
        lineId: l.id.replace(/.*\//, ""),
        quantity: gone
          .filter((g) => g.lineItem.id === l.id)
          .reduce((n, g) => n - g.quantity, l.quantity),
      })),
    );
}

/** As Shopify signs the way back. */
export function signed(params: URLSearchParams, secret: string) {
  const all = new URLSearchParams(params);
  all.delete("hmac");
  all.sort();
  const hmac = createHmac("sha256", secret).update(`${all}`).digest("hex");
  all.set("hmac", hmac);
  return all;
}

async function bodyOf(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
}

/** Starts it for the stores of these apps. Port 0 is any that is free. */
export async function standIn(apps: Apps, port = 0) {
  const stores = new Map<string, Told>();
  const free = Object.keys(apps);
  const of = (address: string): Told => {
    const found = stores.get(address) ?? {
      name: "Example Store",
      currency: "USD",
      granted: SCOPES,
      taxesIncluded: false,
      development: true,
      customers: [{ email: "mara@example.com" }],
      orders: [],
      denied: [],
      waits: false,
      next: [],
      on: {},
      held: [],
      payments: "SUCCESS",
      late: 0,
      before: null,
      refunds: [],
      cancels: [],
      keys: {},
      codes: [],
      access: [],
      refresh: [],
      follower: null,
      calls: [],
    };
    stores.set(address, found);
    return found;
  };

  /** A new pair. The one before goes on working until this one is used. */
  const pair = (it: Told) => {
    it.access.push(made("shpat"));
    it.refresh.push(made("shprt"));
    return {
      access_token: it.access.at(-1),
      scope: it.granted,
      expires_in: 3_600,
      refresh_token: it.refresh.at(-1),
      refresh_token_expires_in: 7_776_000,
    };
  };

  const shopOf = (it: Told, address: string) => ({
    name: it.name,
    myshopifyDomain: address,
    currencyCode: it.currency,
    taxesIncluded: it.taxesIncluded,
  });
  const customer = ({ email, name }: Told["customers"][number], i: number) => ({
    id: `gid://shopify/Customer/${i + 1}`,
    displayName: name ?? "Mara Example",
    createdAt: "2025-02-01T08:00:00Z",
    defaultEmailAddress: email && { emailAddress: email },
  });

  /** What the queries answer, by their names. */
  const queries: Record<
    string,
    (
      it: Told,
      address: string,
      given: { uri: string; email: string; id: string },
    ) => object
  > = {
    Probe: (it, address) => ({
      shop: shopOf(it, address),
      customers: { nodes: it.customers.slice(0, 10).map(customer) },
      orders: { nodes: it.orders.slice(0, 1) },
      products: { nodes: [] },
    }),
    Kind: (it, address) => ({
      shop: {
        ...shopOf(it, address),
        plan: { partnerDevelopment: it.development },
      },
    }),
    // Every payment here is a test, unless the order says otherwise.
    Tested: (it, _, { id }) => {
      const order = shown(it, id) as ShopifyOrder | null;
      const transactions = order?.transactions.map((t) => ({
        test: true,
        ...t,
      }));
      return { order: order && { test: true, ...order, transactions } };
    },
    Still: (it, address) => ({ shop: shopOf(it, address) }),
    Follow: (it, _, { uri }) => {
      const taken = it.follower === uri;
      it.follower = uri;
      return {
        webhookSubscriptionCreate: {
          webhookSubscription: taken ? null : { id: "gid://shopify/W/1" },
          userErrors: taken
            ? [
                {
                  field: ["webhookSubscription", "uri"],
                  message: "Address for this topic has already been taken",
                },
              ]
            : [],
        },
      };
    },
    Sender: (it, address, { email }) => {
      const i = it.customers.findIndex((c) => c.email === email);
      const theirs = it.orders
        .filter((o) => (o.email ?? it.customers[0]?.email) === email)
        .sort((a, b) => `${b.processedAt}`.localeCompare(`${a.processedAt}`));
      return {
        shop: shopOf(it, address),
        customerByIdentifier:
          i < 0
            ? null
            : {
                ...customer(it.customers[i], i),
                orders: { nodes: theirs.slice(0, 20) },
              },
      };
    },
    OneOrder: (it, _, { id }) => ({ order: shown(it, id) }),
    Payment: (it, _, { id }) => {
      const order = it.orders.find((o) => o.id === id) as ShopifyOrder;
      return { order: order ? { transactions: paidWith(order) } : null };
    },
    Acted: (it, _, { id }) => {
      const order = shown(it, id);
      if (it.before && it.late) it.late--;
      return { order };
    },
    Cancellation: (it, _, { id }) => {
      const order = shown(it, id);
      if (it.before && it.late) it.late--;
      return { order: order && { cancellation: null, ...order } };
    },
  };
  /** Says whether it will be cancelled. What does it has only begun by then. */
  function cancel(it: Told, input: CancelInput, next: Answer) {
    it.cancels.push(input);
    const no = (message: string, code = "INVALID") => ({
      job: null,
      orderCancelUserErrors: [{ field: null, message, code }],
    });
    if (next === "refused") return no(WORDS);
    const order = it.orders.find((o) => o.id === input.id) as
      | ShopifyOrder
      | undefined;
    if (!order) return no("Order does not exist", "NOT_FOUND");
    if (order.cancelledAt)
      return no("Cannot cancel an order that has already been canceled");
    if (outThere(order) || order.returnStatus === "IN_PROGRESS")
      return no("Cannot cancel this order");
    release(it, "Job").then(() => {
      if (it.late) it.before = structuredClone(order);
      const back = input.how.includes("originalPaymentMethodsRefund: true");
      cancelAtShopify(order, input.note, back ? [it.payments] : []);
    });
    return {
      job: { id: made("gid://shopify/Job/"), done: false },
      orderCancelUserErrors:
        next === "both" ? no(WORDS).orderCancelUserErrors : [],
    };
  }
  /**
   * One key, one refund. Whether Shopify remembers what it refused is not
   * stated, so this does, which is the worse of the two.
   */
  async function refund(
    it: Told,
    { input, key }: { input: RefundInput; key: string },
    next: Answer,
  ) {
    it.refunds.push({ ...input, key });
    const asked = JSON.stringify(input);
    const before = it.keys[key];
    if (before)
      return before.asked !== asked
        ? noRefund("The same key was used with other parameters")
        : (before.said ??
            noRefund("Another request with this key is running. Try again"));
    const mine: Told["keys"][string] = { asked, said: null };
    it.keys[key] = mine;
    await release(it, "Refund");
    mine.said = next === "refused" ? noRefund(WORDS) : refunded(it, input);
    if (next === "both")
      mine.said = { ...mine.said, userErrors: noRefund(WORDS).userErrors };
    return mine.said;
  }
  async function release(it: Told, name: string) {
    while (it.held.includes(name) && server.listening) await pause(10);
  }
  const said = (code: string, more: object = {}) => ({
    errors: [{ message: WORDS, extensions: { code } }],
    ...more,
  });

  const server = createServer(async (req, res) => {
    const json = (status: number, answer: object) =>
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(answer));
    const page = (html: string) =>
      res
        .writeHead(200, { "content-type": "text/html" })
        .end(`<!doctype html><html lang="en"><title>Shopify</title>${html}`);

    const body = await bodyOf(req);
    const { pathname, searchParams } = new URL(req.url ?? "", self.origin);
    const [, first, second] = pathname.split("/");
    // For the browser tests: a store that no other test has.
    if (first === "free") return json(200, { address: free.shift() });
    if (first === "told")
      return json(200, Object.assign(of(second), JSON.parse(body || "{}")));
    if (first === "removed")
      return json(200, { status: (await remove(second))?.status });
    const app = apps[first];
    if (!app) return page("<h1>Nothing here</h1>");
    const it = of(first);
    const what = pathname.slice(first.length + 2);

    if (what === "admin/oauth/authorize") {
      it.calls.push("authorize");
      if (searchParams.get("client_id") !== app.id)
        return page("<h1>No such app</h1>");
      it.codes.push(made("code"));
      const back = signed(
        new URLSearchParams({
          code: it.codes.at(-1) as string,
          host: "bWFkZS11cA",
          shop: first,
          state: searchParams.get("state") ?? "",
          timestamp: `${Math.floor(Date.now() / 1_000)}`,
        }),
        app.secret,
      );
      const to = `${searchParams.get("redirect_uri")}?${back}`;
      return page(
        `<h1>Install the app</h1><a href="${to.replaceAll("&", "&amp;")}">Approve</a>`,
      );
    }

    const tokens = what === "admin/oauth/access_token";
    const sent = tokens
      ? Object.fromEntries(new URLSearchParams(body))
      : JSON.parse(body || "{}");
    const name: string = tokens
      ? sent.grant_type === "refresh_token"
        ? "renewal"
        : sent.grant_type === "client_credentials"
          ? "credentials"
          : "code"
      : (/(?:query|mutation) (\w+)/.exec(sent.query)?.[1] ?? "");
    it.calls.push(name);
    while (it.waits && !res.closed) await pause(10);
    const next = it.on[name]?.shift() ?? it.next.shift() ?? "yes";
    if (next === "unheard") return res.destroy();
    if (typeof next === "number") return json(next, { errors: WORDS });
    const give = (answer: object) =>
      next === "lost" ? res.destroy() : json(200, answer);

    if (tokens) {
      const no = (status: number, error: string) =>
        json(status, { error, error_description: WORDS });
      if (sent.client_id !== app.id || sent.client_secret !== app.secret)
        return no(400, "invalid_client");
      if (name === "code") {
        // One that was used does not work again.
        const at = it.codes.indexOf(sent.code);
        if (at < 0 || sent.expiring !== "1") return no(400, "invalid_request");
        it.codes.splice(at, 1);
        return give(pair(it));
      }
      // Without a refresh token. Only pnpm test:shopify asks for one like it.
      if (name === "credentials") {
        const { access_token, scope } = pair(it);
        it.refresh.pop();
        return give({ access_token, scope, expires_in: 86_399 });
      }
      const at = it.refresh.indexOf(sent.refresh_token);
      if (at < 0) return no(401, "invalid_grant");
      // Using one ends those before it, and not the one that is used.
      it.refresh.splice(0, at);
      return give(pair(it));
    }

    const refunds = name === "Refund";
    const cancels = name === "Cancel";
    if (
      what !== "admin/api/2026-10/graphql.json" ||
      !(refunds || cancels || queries[name])
    )
      return json(404, { errors: WORDS });
    if (!it.access.includes(`${req.headers["x-shopify-access-token"]}`))
      return json(401, { errors: WORDS });
    if (next === "throttled")
      return json(
        200,
        said("THROTTLED", {
          extensions: {
            cost: {
              requestedQueryCost: 60,
              actualQueryCost: null,
              throttleStatus: {
                maximumAvailable: 1_000,
                currentlyAvailable: 10,
                restoreRate: 100,
              },
            },
          },
        }),
      );
    if (it.denied.some((field) => sent.query.includes(`${field}(`)))
      return json(200, said("ACCESS_DENIED", { data: null }));
    if (refunds && !/@idempotent\(key: \$key\)/.test(sent.query))
      return json(200, said("BAD_REQUEST"));
    if (next === "refused" && !refunds && !cancels)
      return give(
        name === "Follow"
          ? {
              data: {
                webhookSubscriptionCreate: {
                  webhookSubscription: null,
                  userErrors: [{ field: null, message: WORDS }],
                },
              },
            }
          : said("MAX_COST_EXCEEDED"),
      );
    if (!refunds) await release(it, name);
    const answer = refunds
      ? { refundCreate: await refund(it, sent.variables, next) }
      : cancels
        ? {
            orderCancel: cancel(
              it,
              {
                ...sent.variables,
                how: /orderCancel\(([^)]*)\)/.exec(sent.query)?.[1] ?? "",
              },
              next,
            ),
          }
        : queries[name](it, first, sent.variables);
    give({
      data: named(answer, fieldsOf(sent.query)[name]),
      extensions: {
        cost: {
          requestedQueryCost: 14,
          actualQueryCost: 6,
          throttleStatus: {
            maximumAvailable: 1_000,
            currentlyAvailable: 994,
            restoreRate: 100,
          },
        },
      },
    });
  });

  /**
   * Someone removes the app in Shopify: no token works any more, and whoever
   * follows gets the signed message. Gives its answer.
   */
  async function remove(address: string, at = new Date()) {
    const it = of(address);
    const uri = it.follower;
    Object.assign(it, { access: [], refresh: [], follower: null });
    if (!uri) return;
    const body = JSON.stringify({
      name: it.name,
      email: "mara@example.com",
      myshopify_domain: address,
    });
    return self.deliver(
      new Request(uri, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-shopify-topic": "app/uninstalled",
          "x-shopify-shop-domain": address,
          "x-shopify-triggered-at": at.toISOString(),
          "x-shopify-hmac-sha256": createHmac("sha256", apps[address].secret)
            .update(body)
            .digest("base64"),
        },
        body,
      }),
    );
  }

  const self = {
    origin: "http://localhost",
    of,
    remove,
    /** Sends a message. A test without a server puts the route itself here. */
    deliver: (message: Request): Promise<Response> => fetch(message),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
  // By itself Node closes a connection after five seconds without a call, and the
  // app may send its next one on it at that moment, which is then lost. Without
  // that limit the side that asks closes it first.
  server.keepAliveTimeout = 0;
  await new Promise<void>((ok) => server.listen(port, "localhost", ok));
  self.origin += `:${(server.address() as AddressInfo).port}`;
  return self;
}

if (process.argv[1]?.endsWith("shopify-stand-in.ts")) {
  const { SHOPIFY_APPS = "", SHOPIFY_API = "" } = process.env;
  await standIn(JSON.parse(SHOPIFY_APPS), Number(new URL(SHOPIFY_API).port));
}
