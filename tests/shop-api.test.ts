import { beforeAll, describe, expect, test, vi } from "vitest";
import { GET as getCustomer } from "@/app/api/shop/customers/[id]/route";
import { GET as getOrder } from "@/app/api/shop/orders/[number]/route";
import { GET as listOrders } from "@/app/api/shop/orders/route";
import { tenantRoute } from "@/lib/tenant-route";
import { createWorkspace, newEmail, signIn } from "./helpers/auth";
import { owner } from "./helpers/db";

let headers: Headers;
let workspaceId: string;
beforeAll(async () => {
  ({ headers, workspaceId } = await createWorkspace(
    await signIn(newEmail()),
    "Tarn & Field",
  ));
});

const request = (path: string) =>
  new Request(`http://localhost:3000/api${path}`, { headers });
const order = (number: string) =>
  getOrder(request(`/shop/orders/${encodeURIComponent(number)}`), {
    params: Promise.resolve({ number }),
  });
const orders = async (query: string) => {
  const res = await listOrders(request(`/shop/orders${query}`), {
    params: Promise.resolve({}),
  });
  return { status: res.status, body: await res.json() };
};

describe.concurrent("orders", () => {
  test("10482 has everything the torn-tent case needs", async () => {
    const res = await order("10482");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      number: 10482,
      totalCents: 8400,
      refundedCents: 0,
      status: "delivered",
      customer: { name: "Priya N." },
      lines: [{ name: "Beck 2 tent", quantity: 1, unitCents: 8400 }],
    });
    const days = (from: string, to: string) =>
      Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
    expect(days(body.orderedAt, body.shipment.dueAt)).toBe(10);
    expect(days(body.shipment.dueAt, body.shipment.deliveredAt)).toBe(9);
  });

  test("an order that has not shipped has no shipment", async () => {
    const body = await (await order("11200")).json();
    expect(body).toMatchObject({ status: "processing", shipment: null });
  });

  test.each([
    "abc",
    "-1",
    "0",
    "1.5",
    "99999999999999999999",
    "2147483648",
    "10482 ",
    "010482",
    "",
  ])("order number %j is a 404", async (number) => {
    expect((await order(number)).status).toBe(404);
  });

  test("pages run newest first, without gaps or repeats", async () => {
    const seen: number[] = [];
    let cursor: number | null = null;
    do {
      const { body } = await orders(
        cursor ? `?limit=100&cursor=${cursor}` : "?limit=100",
      );
      expect(body.orders).toHaveLength(100);
      seen.push(...body.orders.map((o: { number: number }) => o.number));
      cursor = body.next;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 1200 }, (_, i) => 11200 - i));
  });

  test("the page size is capped and nonsense falls back", async () => {
    const size = async (q: string) => (await orders(q)).body.orders.length;
    expect(
      await Promise.all(["?limit=5000", "?limit=0", "?limit=x"].map(size)),
    ).toEqual([100, 50, 50]);
  });

  test("a malformed cursor is a 404, not a silent first page", async () =>
    expect((await orders("?cursor=abc")).status).toBe(404));
});

describe.concurrent("customers", () => {
  const customer = (id: string) =>
    getCustomer(request(`/shop/customers/${encodeURIComponent(id)}`), {
      params: Promise.resolve({ id }),
    });

  test("shows the person and their orders", async () => {
    const body = await (await customer("cus_1")).json();
    expect(body).toMatchObject({ id: "cus_1", name: "Priya N." });
    expect(body.orders.map((o: { number: number }) => o.number)).toContain(
      10482,
    );
  });

  test.each([
    "nobody",
    "\u0000",
    "'; drop table shop_orders; --",
  ])("customer id %j is a 404", async (id) => {
    expect((await customer(id)).status).toBe(404);
  });
});

describe("the wrapper every tenant route uses", () => {
  test("an unexpected failure leaks nothing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const route = tenantRoute("viewer", async () => {
      throw new Error("secret");
    });
    const res = await route(request("/x"), { params: Promise.resolve({}) });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal" });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  test("a role below the minimum is refused before the handler runs", async () => {
    await owner.query(
      "update auth.member set role = 'viewer' where organization_id = $1",
      [workspaceId],
    );
    const handler = vi.fn();
    const res = await tenantRoute("admin", handler)(request("/x"), {
      params: Promise.resolve({}),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect(handler).not.toHaveBeenCalled();
  });
});
