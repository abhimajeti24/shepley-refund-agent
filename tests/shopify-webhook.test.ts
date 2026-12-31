import { createHmac } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { POST } from "@/app/api/shopify/webhooks/route";
import { authDb } from "@/db/client";
import { asking, finishConnect } from "@/shopify/access";
import { STILL, Still } from "@/shopify/queries";
import { seal } from "@/shopify/seal";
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
  expect(shop.it.calls).not.toContain("Still");
};
/** From now on Shopify refuses our access, as it does once the app is removed. */
const leave = ({ it }: Shop) =>
  void Object.assign(it, { access: [], refresh: [] });
/** Removed, and by our own clock: at this moment or after it. */
const gone = async (shop: Shop, since: Date) => {
  const row = await rowOf(shop.workspaceId);
  expect(row).toMatchObject({ access_token: null, refresh_token: null });
  expect(+row.removed_at).toBeGreaterThanOrEqual(+since);
  expect(+row.removed_at).toBeLessThanOrEqual(Date.now());
};
/** Answered with 503, so that Shopify sends it again, and one line without a name. */
const notYet = async (res: Response, why: string) => {
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ error: "try_again" });
  expect(log.mock.calls).toEqual([[`POST /api/shopify/webhooks: ${why}`]]);
  log.mockClear();
};
const change = ({ workspaceId }: Shop, set: string, ...values: unknown[]) =>
  owner.query(`update stores set ${set} where workspace_id = $1`, [
    workspaceId,
    ...values,
  ]);

/**
 * Sends the message, and while it waits to be written down, `meanwhile` happens
 * to the row. The store has no tokens any more, so nothing is asked before.
 */
async function sendWhile(shop: Shop, meanwhile: string) {
  await change(shop, "access_token = null, refresh_token = null");
  const door = await owner.connect();
  onTestFinished(() => door.query("rollback").then(() => door.release()));
  await door.query("begin");
  const { rows } = await door.query(
    `update stores set ${meanwhile} where workspace_id = $1
       returning pg_backend_pid() pid`,
    [shop.workspaceId],
  );
  const sent = send(shop.address);
  await vi.waitFor(async () => {
    const { rowCount } = await owner.query(
      "select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))",
      [rows[0].pid],
    );
    expect(rowCount).toBe(1);
  }, 10_000);
  await door.query("commit");
  return sent;
}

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
    leave(shop);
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
    leave(shop);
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

describe("believed only when Shopify refuses our access", () => {
  const HOUR = 3_600_000;
  const ago = (hours: number) => ({
    "x-shopify-triggered-at": new Date(Date.now() - hours * HOUR).toISOString(),
  });

  test("one triggered before the last connection changes nothing, however late it comes", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    leave(shop);
    expect((await send(shop.address, ago(1))).status).toBe(200);
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    expect(shop.it.calls).not.toContain("Still");
  });

  test("while the access still works nothing changes, and the next try counts", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    await notYet(await send(shop.address), "The access still works");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    leave(shop);
    const since = new Date();
    expect((await send(shop.address)).status).toBe(200);
    await gone(shop, since);
  });

  test("the hour of a token is over, and a new one is given: it still works", async () => {
    const shop = await shopify.connected();
    shop.it.access = [];
    await notYet(await send(shop.address), "The access still works");
    expect(await rowOf(shop.workspaceId)).toMatchObject({
      access_token: expect.any(String),
      lost_at: null,
      removed_at: null,
    });
    // Also where ours is due, though Shopify would still take it.
    await change(shop, "access_until = now()");
    shop.it.calls = [];
    await notYet(await send(shop.address), "The access still works");
    expect(shop.it.calls).toEqual(["Still"]);
  });

  test("with a time three days back, nothing is due at once", async () => {
    const shop = await shopify.connected();
    await change(shop, "connected_at = now() - interval '9 days'");
    const before = await rowOf(shop.workspaceId);
    await notYet(await send(shop.address, ago(72)), "The access still works");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    // And a real one counts from when we heard of it.
    leave(shop);
    const since = new Date();
    expect((await send(shop.address, ago(72))).status).toBe(200);
    await gone(shop, since);
  });

  test("sent again after the removal, it does not move the time, and asks nothing", async () => {
    const shop = await shopify.connected();
    leave(shop);
    expect((await send(shop.address)).status).toBe(200);
    // Shopify has its answer before the admins have their mail.
    const before = await vi.waitFor(async () => {
      const row = await rowOf(shop.workspaceId);
      expect(row).toMatchObject({
        lost_told_at: expect.any(Date),
        lost_told_to: null,
      });
      return row;
    });
    shop.it.calls = [];
    expect((await send(shop.address)).status).toBe(200);
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    expect(shop.it.calls).toEqual([]);
  });

  test("two at once count once", async () => {
    const shop = await shopify.connected();
    // The other one was faster.
    const res = await sendWhile(shop, "removed_at = '2026-12-01T00:00:00Z'");
    expect(res.status).toBe(200);
    expect((await rowOf(shop.workspaceId)).removed_at).toEqual(
      new Date("2026-12-01T00:00:00Z"),
    );
  });

  test("the store connects again while Shopify is asked: that connection stays", async () => {
    const shop = await shopify.connected();
    leave(shop);
    shop.it.waits = true;
    const sent = send(shop.address);
    await vi.waitFor(() => expect(shop.it.calls).toContain("Still"), 10_000);
    shop.it.waits = false;
    const back = await shopify.approve(shop.admin);
    expect(await finishConnect(back, shop.admin)).toBeNull();
    const before = await rowOf(shop.workspaceId);
    await sent;
    expect(await rowOf(shop.workspaceId)).toEqual(before);
  });

  test("the store connects again after Shopify refused: that connection stays", async () => {
    const shop = await shopify.connected();
    const res = await sendWhile(
      shop,
      `access_token = 'new', refresh_token = 'new',
         connected_at = connected_at + interval '1 ms'`,
    );
    expect(res.status).toBe(200);
    expect(await rowOf(shop.workspaceId)).toMatchObject({
      access_token: "new",
      removed_at: null,
    });
  });

  test("another question renews the pair after Shopify refused: that one works, and stays", async () => {
    const shop = await shopify.connected();
    const res = await sendWhile(
      shop,
      "access_token = 'new', refresh_token = 'new'",
    );
    await notYet(res, "The access still works");
    expect(await rowOf(shop.workspaceId)).toMatchObject({
      access_token: "new",
      refresh_token: "new",
      removed_at: null,
    });
  });

  test("the row is locked for long: the answer comes within 5 seconds, and the next try counts", async () => {
    const shop = await shopify.connected();
    await change(shop, "access_token = null, refresh_token = null");
    const before = await rowOf(shop.workspaceId);
    const door = await owner.connect();
    onTestFinished(() => door.query("rollback").then(() => door.release()));
    await door.query("begin");
    await door.query("select from stores where workspace_id = $1 for update", [
      shop.workspaceId,
    ]);
    // After the 3 seconds that the questions may take there are 2 left.
    const over = setTimeout(() => door.query("rollback"), 6_000);
    onTestFinished(() => clearTimeout(over));
    const began = Date.now();
    const res = await send(shop.address);
    expect(Date.now() - began).toBeLessThan(2_000);
    await notYet(res, "canceling statement due to lock timeout");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    await door.query("rollback");
    const since = new Date();
    expect((await send(shop.address)).status).toBe(200);
    await gone(shop, since);
  });

  test("Shopify hangs: the answer comes within 5 seconds, and nothing changes", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    shop.it.waits = true;
    const began = Date.now();
    const res = await send(shop.address);
    expect(Date.now() - began).toBeLessThan(5_000);
    await notYet(res, "Shopify did not answer in time");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
  });

  test("the 3 seconds are for the question and the renewal together", async () => {
    const shop = await shopify.connected();
    leave(shop);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    expect((await send(shop.address)).status).toBe(200);
    expect(timeout.mock.calls).toEqual([[3_000]]);
  });

  test.for([
    402, 403, 423, 500, 503,
  ])("a store that answers %i is not removed: frozen, locked or away", async (status) => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    // To the question, and to the renewal after a 401.
    for (const next of [[status], [401, status]]) {
      shop.it.next = [...next];
      await notYet(await send(shop.address), `Shopify answered ${status}`);
      expect(await rowOf(shop.workspaceId)).toEqual(before);
    }
  });

  test("a missing permission is no refusal of the access", async () => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ errors: [{ extensions: { code: "ACCESS_DENIED" } }] }),
    );
    await notYet(await send(shop.address), "Shopify refused: ACCESS_DENIED");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
  });

  test.for([
    400, 401,
  ])("a renewal refused with %i and no word for it counts here, and nowhere else", async (status) => {
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    shop.it.next = [401, status];
    await expect(asking(shop.workspaceId)(STILL, {}, Still)).rejects.toThrow(
      `Shopify answered ${status}`,
    );
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    shop.it.next = [401, status];
    const since = new Date();
    expect((await send(shop.address)).status).toBe(200);
    await gone(shop, since);
  });

  test("a store that was lost before: 48 hours count from now, and nothing is asked", async () => {
    const shop = await shopify.connected();
    leave(shop);
    await expect(asking(shop.workspaceId)(STILL, {}, Still)).rejects.toThrow(
      "invalid_grant",
    );
    shop.it.calls = [];
    const since = new Date();
    expect((await send(shop.address)).status).toBe(200);
    await gone(shop, since);
    expect(shop.it.calls).toEqual([]);
  });

  test("tokens that nobody can read any more, as after a new key: that is no access either", async () => {
    // .env.example says to remove the app then, and to connect again.
    const shop = await shopify.connected();
    await change(shop, "access_token = $2", seal("made up", "another key"));
    shop.it.calls = [];
    const since = new Date();
    expect((await send(shop.address)).status).toBe(200);
    await gone(shop, since);
    expect(shop.it.calls).toEqual([]);
    const back = await shopify.approve(shop.admin);
    expect(await finishConnect(back, shop.admin)).toBeNull();
  });

  test("another signed message with the topic of a removal changes nothing", async () => {
    // The topic is not signed: whoever has any message of Shopify's could say so.
    const shop = await shopify.connected();
    const before = await rowOf(shop.workspaceId);
    const body = JSON.stringify({ id: 1, total_price: "10.00" });
    const headers = {
      "x-shopify-hmac-sha256": signatureOf(body, shop.address),
    };
    await notYet(
      await send(shop.address, headers, body),
      "The access still works",
    );
    expect(await rowOf(shop.workspaceId)).toEqual(before);
  });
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
    leave(shop);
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
    leave(shop);
    const since = new Date();
    const sent = await send(shop.address, { "x-shopify-triggered-at": time });
    expect(sent.status).toBe(200);
    await gone(shop, since);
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
  expect(shop.it.calls).toEqual([]);
});

test("a database that is gone: 503, so that Shopify sends it again", async () => {
  const shop = await shopify.connected();
  await change(shop, "access_token = null, refresh_token = null");
  vi.spyOn(authDb, "select").mockImplementationOnce(() => {
    throw new Error(`Failed query: ${shop.address}`, {
      cause: new Error("connection lost"),
    });
  });
  await notYet(await send(shop.address), "connection lost");
  const since = new Date();
  expect((await send(shop.address)).status).toBe(200);
  await gone(shop, since);
});
