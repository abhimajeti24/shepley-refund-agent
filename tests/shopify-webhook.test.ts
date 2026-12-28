import { createHmac } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { POST } from "@/app/api/shopify/webhooks/route";
import { authDb } from "@/db/client";
import { finishConnect } from "@/shopify/access";
import { owner } from "./helpers/db";
import { rowOf } from "./helpers/shopify";

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
// No server runs here: the stand-in hands its message to the route.
shopify.deliver = POST;
afterAll(() => shopify.close());

type Shop = Awaited<ReturnType<typeof shopify.connected>>;
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const signatureOf = (body: string, address: string) =>
  createHmac("sha256", shopify.apps[address].secret)
    .update(body)
    .digest("base64");
const BODY = '{"email":"mara@example.com"}';
/** The message that the app was removed, with these headers instead. */
const send = (
  address: string,
  headers: Record<string, string | null> = {},
  body: BodyInit = BODY,
) => {
  const all = {
    "x-shopify-topic": "app/uninstalled",
    "x-shopify-shop-domain": address,
    "x-shopify-triggered-at": new Date().toISOString(),
    "x-shopify-hmac-sha256": signatureOf(BODY, address),
    ...headers,
  };
  return POST(
    new Request("http://localhost:3000/api/shopify/webhooks", {
      method: "POST",
      headers: Object.entries(all).filter(
        (entry): entry is [string, string] => entry[1] !== null,
      ),
      body,
      duplex: "half",
    } as RequestInit),
  );
};
/** Answered with 401, nothing changed, and nothing logged: anybody can knock. */
const refused = async (res: Response, shop: Shop, before: unknown) => {
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: "unauthorized" });
  expect(await rowOf(shop.workspaceId)).toEqual(before);
  expect(log).not.toHaveBeenCalled();
};
const gone = async (shop: Shop, at: Date) =>
  expect(await rowOf(shop.workspaceId)).toMatchObject({
    access_token: null,
    refresh_token: null,
    removed_at: at,
  });

test("when the app is removed in Shopify, its tokens are deleted at once", async () => {
  const [shop, other] = [await shopify.connected(), await shopify.connected()];
  const before = await rowOf(other.workspaceId);
  const at = new Date();
  expect((await shopify.remove(shop.address, at))?.status).toBe(200);
  await gone(shop, at);
  expect(await rowOf(other.workspaceId)).toEqual(before);
  expect(log).not.toHaveBeenCalled();
});

describe("refused, with nothing changed", () => {
  test.for([
    ["none", () => null],
    ["an empty one", () => ""],
    ["one that is shorter", (right) => right.slice(1)],
    ["one that is longer", (right) => `${right}=`],
    [
      "the right one as hex",
      (right) => Buffer.from(right, "base64").toString("hex"),
    ],
  ] satisfies [
    string,
    (right: string) => string | null,
  ][])("the signature: %s", async ([, other]) => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    const res = await send(shop.address, {
      "x-shopify-hmac-sha256": other(signatureOf(BODY, shop.address)),
    });
    await refused(res, shop, before);
    // The same bytes with the right one are taken.
    expect((await send(shop.address)).status).toBe(200);
    expect((await rowOf(shop.workspaceId)).access_token).toBeNull();
  });

  test("a right signature over other bytes, also ones that mean the same", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    for (const other of ["{}", "", ` ${BODY}`])
      await refused(await send(shop.address, {}, other), shop, before);
  });

  test("a store cannot speak for another one", async () => {
    const [shop, other] = [
      await shopify.connected(),
      await shopify.connected(),
    ];
    const before = await rowOf(shop.workspaceId);
    const signature = signatureOf(BODY, other.address);
    const res = await send(shop.address, {
      "x-shopify-hmac-sha256": signature,
    });
    await refused(res, shop, before);
  });

  test("the address that an admin came back to, sent as a message", async () => {
    // Shopify signs both with the same secret, once as hex and once as base64.
    const shop = await shopify.connected();
    const back = await shopify.approve(shop.admin);
    const hmac = Buffer.from(back.get("hmac") as string, "hex");
    back.delete("hmac");
    const body = `${back}`;
    const signature = signatureOf(body, shop.address);
    expect(hmac.toString("base64")).toBe(signature);
    const before = await rowOf(shop.workspaceId);
    const res = await send(
      shop.address,
      { "x-shopify-hmac-sha256": signature },
      body,
    );
    await refused(res, shop, before);
  });

  test.for([
    "",
    "null",
    "7",
    '"made up"',
    "[]",
    '[{"myshopify_domain":null}]',
    "{",
    '{"myshopify_domain":"other-store.myshopify.com"}',
    '{"myshopify_domain":""}',
  ])("a body that is no message about this store, though it is signed: %j", async (body) => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    for (const topic of ["app/uninstalled", "orders/create"])
      await refused(
        await send(
          shop.address,
          {
            "x-shopify-topic": topic,
            "x-shopify-hmac-sha256": signatureOf(body, shop.address),
          },
          body,
        ),
        shop,
        before,
      );
  });

  test("a store that has no app here", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    for (const domain of [
      "other-store.myshopify.com",
      shop.address.toUpperCase(),
      "constructor",
      "",
      null,
    ]) {
      const res = await send(shop.address, { "x-shopify-shop-domain": domain });
      await refused(res, shop, before);
    }
  });

  test("more than 64 KB, dropped at the bound and the connection with it", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    const signed = (body: string) =>
      send(
        shop.address,
        { "x-shopify-hmac-sha256": signatureOf(body, shop.address) },
        body,
      );
    const res = await signed(BODY.padEnd(65_537));
    expect(res.status).toBe(400);
    expect(res.headers.get("connection")).toBe("close");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    expect((await signed(BODY.padEnd(65_536))).status).toBe(200);
  });

  test("a body that breaks off", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    const broken = new ReadableStream({
      pull: (to) => to.error(new Error("aborted")),
    });
    expect((await send(shop.address, {}, broken)).status).toBe(400);
    expect(await rowOf(shop.workspaceId)).toEqual(before);
  });
});

test("one triggered before the last connection changes nothing, however late it comes", async () => {
  const shop = await shopify.connected();
  await owner.query(
    "update stores set connected_at = now() - interval '1 hour' where workspace_id = $1",
    [shop.workspaceId],
  );
  const removal = new Date(Date.now() - 30_000);
  await shopify.remove(shop.address, removal);
  await gone(shop, removal);
  const back = await shopify.approve(shop.admin);
  expect(await finishConnect(back, shop.admin)).toBeNull();
  const before = await rowOf(shop.workspaceId);
  const late = { "x-shopify-triggered-at": removal.toISOString() };
  expect((await send(shop.address, late)).status).toBe(200);
  expect(await rowOf(shop.workspaceId)).toEqual(before);
  // The next one counts.
  const next = new Date();
  await send(shop.address, { "x-shopify-triggered-at": next.toISOString() });
  await gone(shop, next);
});

test("a removal is heard with the name of the store in it, and without", async () => {
  for (const more of [
    (address: string) => ({ myshopify_domain: address }),
    () => ({ myshopify_domain: null }),
    () => ({}),
  ]) {
    const shop = await shopify.connected();
    const body = JSON.stringify({ id: 1, ...more(shop.address) });
    const signature = signatureOf(body, shop.address);
    const headers = { "x-shopify-hmac-sha256": signature };
    expect((await send(shop.address, headers, body)).status).toBe(200);
    expect((await rowOf(shop.workspaceId)).access_token).toBeNull();
  }
});

test("without a time that has passed, it was removed now", async () => {
  for (const time of [
    null,
    "",
    "yesterday",
    new Date(Date.now() + 86_400_000).toISOString(),
  ]) {
    const shop = await shopify.connected();
    const before = Date.now();
    const sent = await send(shop.address, { "x-shopify-triggered-at": time });
    expect(sent.status).toBe(200);
    const { removed_at } = await rowOf(shop.workspaceId);
    expect(+removed_at).toBeGreaterThanOrEqual(before);
    expect(+removed_at).toBeLessThanOrEqual(Date.now());
  }
});

test("a message about something else is taken, and changes nothing", async () => {
  const shop = await shopify.connected();
  const before = await rowOf(shop.workspaceId);
  for (const topic of ["orders/create", "app/uninstalledx", "", null]) {
    const res = await send(shop.address, { "x-shopify-topic": topic });
    expect(res.status).toBe(200);
  }
  expect(await rowOf(shop.workspaceId)).toEqual(before);
});

test("a store that was never connected stays new", async () => {
  const shop = await shopify.shop();
  const before = await rowOf(shop.workspaceId);
  expect((await send(shop.address)).status).toBe(200);
  expect(await rowOf(shop.workspaceId)).toEqual(before);
});

test("a database that is gone: 503, so that Shopify sends it again", async () => {
  const shop = await shopify.connected();
  vi.spyOn(authDb, "update").mockImplementationOnce(() => {
    throw new Error(`Failed query: ${shop.address}`, {
      cause: new Error("connection lost"),
    });
  });
  const res = await send(shop.address);
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ error: "try_again" });
  expect(log.mock.calls).toEqual([
    ["POST /api/shopify/webhooks: connection lost"],
  ]);
  expect((await send(shop.address)).status).toBe(200);
  expect((await rowOf(shop.workspaceId)).access_token).toBeNull();
});
