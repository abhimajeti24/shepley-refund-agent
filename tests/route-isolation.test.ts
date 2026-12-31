import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { makeKey } from "@/api/keys";
import { requireMember } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { cases, shopCustomers, shopOrders } from "@/db/schema";
import { createWorkspace, newEmail, signIn } from "./helpers/auth";
import { owner } from "./helpers/db";

// Made up. The route for Razorpay is only there with them, and nothing it gets
// here is signed, so nobody is asked.
vi.hoisted(() =>
  Object.assign(process.env, {
    RAZORPAY_API: "http://localhost:9",
    RAZORPAY_KEY_ID: "rzp_test_MadeUp",
    RAZORPAY_KEY_SECRET: "made-up-secret",
    RAZORPAY_WEBHOOK_SECRET: "w".repeat(32),
    RAZORPAY_TEAM_PLAN: "plan_MadeUp",
  }),
);
// A ticket that is taken starts a run, and none runs here.
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  start: vi.fn(async () => ({ runId: `wrun_${Math.random()}` })),
}));

type Shop = {
  workspaceId: string;
  headers: Headers;
  canaryId: string;
  key: string;
};
type Case = {
  /** What shop B asks for, aimed at shop A's data. */
  url: (a: Shop) => string;
  params?: (a: Shop) => Record<string, string>;
  /** The same request for something that exists nowhere. */
  missing?: { url: string; params: Record<string, string> };
  /** Opened by an API key, not by a session. */
  as?: "key";
  /** What is sent, by shop A and by the others. */
  body?: (shop: Shop, a: Shop) => unknown;
};

const canaryTicket = {
  from: "canary@example.com",
  subject: "Isolation Canary",
  message: "Please help.",
};

// Every exported method of every route file must be listed here.
// "public" needs no sign-in. "auth" is Better Auth, covered by auth.test.ts and
// mcp-auth.test.ts.
// "signed" is opened by a signature over its body, covered by
// billing-webhook.test.ts and shopify-webhook.test.ts. "back" is where Shopify
// sends an admin back to, covered by shopify-access.test.ts. "scheduled" is
// called by the host once a day and tells nothing, covered by daily.test.ts.
const routes: Record<
  string,
  "public" | "auth" | "signed" | "back" | "scheduled" | Case
> = {
  "GET health": "public",
  "GET auth/[...all]": "auth",
  "POST auth/[...all]": "auth",
  "GET auth/oauth2/authorize": "auth",
  "POST billing/razorpay": "signed",
  "POST daily": "scheduled",
  "GET shopify/callback": "back",
  "POST shopify/webhooks": "signed",
  "GET shop/orders": { url: () => "/api/shop/orders?limit=100" },
  "GET shop/orders/[number]": {
    url: () => "/api/shop/orders/99001",
    params: () => ({ number: "99001" }),
    missing: { url: "/api/shop/orders/99002", params: { number: "99002" } },
  },
  "GET shop/customers/[id]": {
    url: (a) => `/api/shop/customers/${a.canaryId}`,
    params: (a) => ({ id: a.canaryId }),
    missing: { url: "/api/shop/customers/nobody", params: { id: "nobody" } },
  },
  "GET export": { url: () => "/api/export" },
  // Shop A sends its ticket again. Another shop, under the same
  // Idempotency-Key, sends its own and gets a case of its own.
  "POST v1/tickets": {
    as: "key",
    url: () => "/api/v1/tickets",
    body: (shop, a) =>
      shop === a ? canaryTicket : { ...canaryTicket, subject: "Our own" },
  },
  "GET v1/cases/[id]": {
    as: "key",
    url: (a) => `/api/v1/cases/case-${a.canaryId}`,
    params: (a) => ({ id: `case-${a.canaryId}` }),
    missing: { url: "/api/v1/cases/nothing", params: { id: "nothing" } },
  },
};

type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const files = import.meta.glob<Record<string, Handler>>(
  "../src/app/api/**/route.ts",
);
const handlers: Record<string, Handler> = {};
for (const [file, load] of Object.entries(files)) {
  const path = file.replace("../src/app/api/", "").replace("/route.ts", "");
  for (const [name, handler] of Object.entries(await load()))
    if (METHODS.includes(name)) handlers[`${name} ${path}`] = handler;
}

const tenant = Object.entries(routes).filter(
  (entry): entry is [string, Case] => typeof entry[1] === "object",
);
const call = (
  key: string,
  url: string,
  params: Record<string, string> = {},
  headers = new Headers(),
  body?: unknown,
) => {
  const sent = new Headers(headers);
  if (body) {
    sent.set("content-type", "application/json");
    sent.set("idempotency-key", "canary");
  }
  return handlers[key](
    new Request(`http://localhost:3000${url}`, {
      method: key.split(" ")[0],
      headers: sent,
      body: body ? JSON.stringify(body) : undefined,
    }),
    { params: Promise.resolve(params) },
  );
};
/** A request as this shop makes it: with its session, or with its key. */
const ask = (
  key: string,
  route: Case,
  shop: Shop,
  { url = route.url(a), params = route.params?.(a) } = {},
) =>
  call(
    key,
    url,
    params,
    route.as === "key"
      ? new Headers({ authorization: `Bearer ${shop.key}` })
      : shop.headers,
    route.body?.(shop, a),
  );

let a: Shop;
let b: Shop;
/** A third shop, whose user is a guest. */
let guest: Shop;
const others = [
  ["shop B", () => b],
  ["a guest", () => guest],
] as const;
/** Set in the database: opening a guest shop needs a workflow, and none runs here. */
const setGuest = async (shop: Shop, to: boolean) => {
  const { userId } = await requireMember(shop.headers);
  await owner.query(`update auth."user" set guest = $2 where id = $1`, [
    userId,
    to,
  ]);
};
beforeAll(async () => {
  [a, b, guest] = await Promise.all(
    ["Shop A", "Shop B", "Guest shop to be"].map(async (name) => ({
      ...(await createWorkspace(await signIn(newEmail()), name)),
      canaryId: `canary-${randomUUID()}`,
      key: "",
    })),
  );
  await setGuest(guest, true);
  expect((await requireMember(guest.headers)).guest).toBe(true);
  for (const shop of [a, b, guest]) {
    const made = await makeKey(await requireMember(shop.headers), "Isolation");
    if (typeof made === "string") throw new Error(made);
    shop.key = made.key;
  }
  // Both shops come from the same generator, so ordinary rows look alike.
  // This one exists only in shop A.
  await withWorkspace(a.workspaceId, async (tx) => {
    await tx.insert(shopCustomers).values({
      workspaceId: a.workspaceId,
      id: a.canaryId,
      name: "Isolation Canary",
      email: "canary@example.com",
      createdAt: new Date(),
    });
    await tx.insert(shopOrders).values({
      workspaceId: a.workspaceId,
      id: "canary-order",
      number: 99001,
      customerId: a.canaryId,
      status: "processing",
      totalCents: 100,
      cardLast4: "0000",
      orderedAt: new Date(),
    });
    await tx.insert(cases).values({
      workspaceId: a.workspaceId,
      id: `case-${a.canaryId}`,
      fromEmail: canaryTicket.from,
      subject: canaryTicket.subject,
      message: canaryTicket.message,
      state: "closed",
      idempotencyKey: "canary",
    });
  });
});

// Guests are counted, and pnpm test runs the guest tests on this database next.
afterAll(() => setGuest(guest, false));

test("every route and method is listed", () =>
  expect(Object.keys(handlers).sort()).toEqual(Object.keys(routes).sort()));

test.each(
  Object.keys(routes).filter((key) => routes[key] === "signed"),
)("%s is opened by no session and no key", async (key) => {
  const body = {
    created_at: Math.floor(Date.now() / 1_000),
    payload: { subscription: { entity: { id: "sub_MadeUp" } } },
  };
  for (const headers of [
    new Headers(),
    a.headers,
    new Headers({ authorization: `Bearer ${a.key}` }),
  ]) {
    const res = await call(key, `/api/${key.split(" ")[1]}`, {}, headers, body);
    const razorpay = key.includes("razorpay");
    expect(res.status).toBe(razorpay ? 400 : 401);
    expect(await res.json()).toEqual({
      error: razorpay ? "bad_request" : "unauthorized",
    });
  }
});

describe.concurrent.each(tenant)("%s", (key, route) => {
  const open = route.as === "key";

  test("signed out is 401", async () => {
    const res = await call(
      key,
      route.url(a),
      route.params?.(a),
      new Headers(),
      route.body?.(a, a),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      error: open ? "bad_key" : "signed_out",
    });
  });

  test("is not opened by the other way in", async () => {
    // A session does not open a route for keys, nor a key one for sessions.
    const res = await call(
      key,
      route.url(a),
      route.params?.(a),
      open ? a.headers : new Headers({ authorization: `Bearer ${a.key}` }),
      route.body?.(a, a),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      error: open ? "bad_key" : "signed_out",
    });
  });

  test("shop A can read it, so the next test is not passing on nothing", async () => {
    const res = await ask(key, route, a);
    expect(res.status).toBe(route.body ? 201 : 200);
    expect(await res.text()).toContain("Isolation Canary");
  });

  test.for(others)("%s never receives shop A's data", async ([, as]) => {
    const res = await ask(key, route, as());
    expect(res.status).toBe(route.missing ? 404 : route.body ? 201 : 200);
    const body = await res.text();
    expect(body).not.toContain("Isolation Canary");
    expect(body).not.toContain(a.canaryId);
    expect(body).not.toContain(a.workspaceId);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  test.runIf(route.missing).for(others)(
    "%s finds shop A's record exactly like one that does not exist",
    async ([, as]) => {
      const [foreign, missing] = await Promise.all([
        ask(key, route, as()),
        ask(key, route, as(), route.missing),
      ]);
      expect(foreign.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(await foreign.text()).toBe(await missing.text());
    },
  );
});
