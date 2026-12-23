import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { requireMember } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { shopCustomers, shopOrders } from "@/db/schema";
import { createWorkspace, newEmail, signIn } from "./helpers/auth";
import { owner } from "./helpers/db";

type Shop = { workspaceId: string; headers: Headers; canaryId: string };
type Case = {
  /** What shop B asks for, aimed at shop A's data. */
  url: (a: Shop) => string;
  params?: (a: Shop) => Record<string, string>;
  /** The same request for something that exists nowhere. */
  missing?: { url: string; params: Record<string, string> };
};

// Every exported method of every route file must be listed here.
// "public" needs no sign-in. "auth" is Better Auth, covered by auth.test.ts.
const routes: Record<string, "public" | "auth" | Case> = {
  "GET health": "public",
  "GET auth/[...all]": "auth",
  "POST auth/[...all]": "auth",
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
) =>
  handlers[key](
    new Request(`http://localhost:3000${url}`, {
      method: key.split(" ")[0],
      headers,
    }),
    { params: Promise.resolve(params) },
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
    })),
  );
  await setGuest(guest, true);
  expect((await requireMember(guest.headers)).guest).toBe(true);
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
  });
});

// Guests are counted, and pnpm test runs the guest tests on this database next.
afterAll(() => setGuest(guest, false));

test("every route and method is listed", () =>
  expect(Object.keys(handlers).sort()).toEqual(Object.keys(routes).sort()));

describe.concurrent.each(tenant)("%s", (key, route) => {
  test("signed out is 401", async () => {
    const res = await call(key, route.url(a), route.params?.(a));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "signed_out" });
  });

  test("shop A can read it, so the next test is not passing on nothing", async () => {
    const res = await call(key, route.url(a), route.params?.(a), a.headers);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Isolation Canary");
  });

  test.for(others)("%s never receives shop A's data", async ([, as]) => {
    const res = await call(key, route.url(a), route.params?.(a), as().headers);
    expect(res.status).toBe(route.missing ? 404 : 200);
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
        call(key, route.url(a), route.params?.(a), as().headers),
        call(
          key,
          route.missing?.url as string,
          route.missing?.params,
          as().headers,
        ),
      ]);
      expect(foreign.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(await foreign.text()).toBe(await missing.text());
    },
  );
});
