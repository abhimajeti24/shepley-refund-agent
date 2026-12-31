import { inspect } from "node:util";
import { renderToStaticMarkup } from "react-dom/server";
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
import { connectAction } from "@/app/(app)/shop/connect-action";
import Orders from "@/app/(app)/shop/page";
import { GET } from "@/app/api/shopify/callback/route";
import { requireMember } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { KEPT } from "@/daily/kept";
import * as client from "@/db/client";
import { env } from "@/lib/env";
import { storeOf } from "@/shop/store";
import { asking, beginConnect, finishConnect, removed } from "@/shopify/access";
import {
  ShopifyDenied,
  ShopifyDown,
  ShopifyFrozen,
  ShopifyGone,
} from "@/shopify/calls";
import { PROBE, Probe } from "@/shopify/queries";
import { seal, unseal } from "@/shopify/seal";
import { isShopifysBody, isShopifysWayBack } from "@/shopify/signed";
import { signed, WORDS } from "../e2e/shopify-stand-in";
import { newEmail, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";
import { rowOf } from "./helpers/shopify";

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
// What Next.js gives a page and an action.
let asker = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asker }));

type Shop = Awaited<ReturnType<typeof shopify.shop>>;
type Params = URLSearchParams;
const MINUTE = 60_000;

/** All that was logged, and every error that a call gave. */
let printed: unknown[];
beforeEach(() => {
  printed = [];
  for (const how of ["error", "warn", "info", "log"] as const)
    vi.spyOn(console, how).mockImplementation((...line) => {
      printed.push(line);
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  // After every test here, whatever it was about.
  const text = inspect(printed, { depth: 9 });
  for (const secret of [
    WORDS,
    "mara@",
    "shpat_",
    "shprt_",
    "code_",
    "made-up-",
    ".myshopify.com",
    "Example Store",
  ])
    expect(text.includes(secret), `prints ${secret}`).toBe(false);
});
afterAll(() => shopify.close());

const errorOf = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(Error);
  printed.push(error);
  return error as Error;
};
/** One question to Shopify, as any other. */
const ask = ({ workspaceId }: Shop, signal?: AbortSignal) =>
  asking(workspaceId, signal)(PROBE, {}, Probe);
const renewals = ({ it }: Shop) =>
  it.calls.filter((name) => name === "renewal").length;
const stateOf = ({ workspaceId }: Shop) =>
  client.withWorkspace(workspaceId, storeOf);
const nameOf = async ({ workspaceId }: Shop) =>
  (
    await owner.query("select name from auth.organization where id = $1", [
      workspaceId,
    ])
  ).rows[0].name;
const change = ({ workspaceId }: Shop, set: string) =>
  owner.query(`update stores set ${set} where workspace_id = $1`, [
    workspaceId,
  ]);
/** Makes the access token one that has to be renewed. */
const wearOut = (shop: Shop) =>
  change(shop, "access_until = now() + interval '119 seconds'");
/** Holds the row of a store until the test lets go. */
async function holding({ workspaceId }: Shop) {
  const door = await owner.connect();
  onTestFinished(() => door.query("rollback").then(() => door.release()));
  await door.query("begin");
  const { rows } = await door.query(
    `select pg_backend_pid() pid from stores where workspace_id = $1 for update`,
    [workspaceId],
  );
  return { door, pid: rows[0].pid as number };
}
/** Until this many wait for what this connection holds. */
const waiting = (pid: number, count = 1) =>
  vi.waitFor(async () => {
    const { rowCount } = await owner.query(
      "select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))",
      [pid],
    );
    expect(rowCount).toBe(count);
  }, 10_000);

describe("a sealed token", () => {
  test("opens where it was sealed for, and is another one each time", () => {
    const [one, two] = [seal("made up", "a store"), seal("made up", "a store")];
    expect(one).not.toBe(two);
    expect(one).toMatch(/^[\w-]+$/);
    for (const sealed of [one, two])
      expect(unseal(sealed, "a store")).toBe("made up");
  });

  test("opens in no other row or column", () => {
    const sealed = seal("made up", "a store access_token");
    for (const about of ["a store refresh_token", "b store access_token", ""])
      expect(() => unseal(sealed, about)).toThrow();
  });

  test("does not open when a byte of it changed, or some are missing", () => {
    const sealed = Buffer.from(seal("made up", "a"), "base64url");
    for (let i = 0; i < sealed.length; i++) {
      const other = Buffer.from(sealed);
      other[i] ^= 1;
      expect(() => unseal(other.toString("base64url"), "a")).toThrow();
    }
    // A tag may be shorter in this cipher, and is then easier to guess.
    for (let i = 0; i < sealed.length; i++)
      expect(() =>
        unseal(sealed.subarray(0, i).toString("base64url"), "a"),
      ).toThrow();
  });
});

describe("Shopify's signatures", () => {
  // The example in Shopify's own documentation, with its secret "hush".
  const example =
    "code=0907a61c0c8d55e99db179b68161bc00&hmac=700e2dadb827fcc8609e9d5ce208b2e9cdaab9df07390d2cbca10d7c328fc4bf&shop=some-shop.myshopify.com&state=0.6784241404160823&timestamp=1337178173";

  test("the way back, by Shopify's own example", () => {
    const params = new URLSearchParams(example);
    expect(isShopifysWayBack(params, "hush")).toBe(true);
    expect(isShopifysWayBack(params, "hushed")).toBe(false);
    // In another order, and with the old kind of signature beside it.
    const mixed = new URLSearchParams([...params].reverse());
    mixed.set("signature", "0".repeat(32));
    expect(isShopifysWayBack(mixed, "hush")).toBe(true);
    for (const [name, value] of [
      ["code", "1"],
      ["shop", "other-store.myshopify.com"],
      ["state", "1"],
      ["timestamp", "1337178174"],
      ["more", "1"],
      ["hmac", ""],
      ["hmac", "700e2dad"],
    ]) {
      const other = new URLSearchParams(example);
      other.set(name, value);
      expect(isShopifysWayBack(other, "hush"), `${name} ${value}`).toBe(false);
    }
    params.delete("hmac");
    expect(isShopifysWayBack(params, "hush")).toBe(false);
  });

  test("a body, by its bytes", () => {
    // Made with: printf '{"a":1}' | openssl dgst -sha256 -hmac hush -binary | base64
    const signature = "3+Yq/TpwjqJ7IXuMq8EfED7b+y0XbokqOKLUdagDxMI=";
    const body = Buffer.from('{"a":1}');
    expect(isShopifysBody(body, signature, "hush")).toBe(true);
    expect(isShopifysBody(body, signature, "hushed")).toBe(false);
    expect(isShopifysBody(Buffer.from('{"a": 1}'), signature, "hush")).toBe(
      false,
    );
    for (const other of ["", signature.slice(1), `${signature}=`])
      expect(isShopifysBody(body, other, "hush")).toBe(false);
  });
});

describe("connecting", () => {
  test("the whole way, and the database holds neither token in plain text", async () => {
    const shop = await shopify.shop();
    const { address, workspaceId, admin, it } = shop;
    it.name = ` ${"Mara's hats, ".repeat(6)}`;
    it.currency = "INR";
    const to = new URL(await beginConnect(admin));
    expect(to.origin + to.pathname).toBe(
      `${shopify.origin}/${address}/admin/oauth/authorize`,
    );
    const asked = Object.fromEntries(to.searchParams);
    expect(asked).toEqual({
      client_id: shopify.apps[address].id,
      scope: "read_orders,write_orders,read_customers,read_products",
      redirect_uri: `${env.BETTER_AUTH_URL}/api/shopify/callback`,
      // 32 bytes.
      state: expect.stringMatching(/^[\w-]{43}$/),
    });
    // Whoever reads the database cannot finish what somebody began.
    expect(JSON.stringify(await rowOf(workspaceId))).not.toContain(asked.state);

    const before = Date.now();
    const back = await shopify.approve(admin);
    expect(await finishConnect(back, admin)).toBeNull();
    expect(it.calls).toEqual(["authorize", "code", "Probe", "Follow"]);
    expect(it.follower).toBe(`${env.BETTER_AUTH_URL}/api/shopify/webhooks`);
    expect(await stateOf(shop)).toEqual({
      address,
      state: "connected",
      currency: "INR",
      name: "Mara's hats, Mara's hats, Mara's hats, Mara's hats, Mara's hats, Mara's hats,",
      policyConfirmedAt: null,
      policyConfirmedBy: null,
    });
    // 60 characters, without the space in front.
    expect(await nameOf(shop)).toBe(
      "Mara's hats, Mara's hats, Mara's hats, Mara's hats, Mara's",
    );

    const row = await rowOf(workspaceId);
    const [access, refresh] = [it.access[0], it.refresh[0]];
    const { rows } = await owner.query(
      "select s::text from stores s where workspace_id = $1",
      [workspaceId],
    );
    for (const token of [access, refresh]) {
      expect(rows[0].s.includes(token)).toBe(false);
      // Not hidden behind a spelling either.
      for (const how of ["base64", "base64url", "hex"] as const)
        expect(rows[0].s.includes(Buffer.from(token).toString(how))).toBe(
          false,
        );
    }
    expect(unseal(row.access_token, `${address} access_token`)).toBe(access);
    expect(unseal(row.refresh_token, `${address} refresh_token`)).toBe(refresh);
    for (const [until, seconds] of [
      [row.access_until, 3_600],
      [row.refresh_until, 7_776_000],
    ]) {
      expect(+until).toBeGreaterThanOrEqual(before + seconds * 1_000);
      expect(+until).toBeLessThanOrEqual(Date.now() + seconds * 1_000);
    }
    expect(await ask(shop)).toMatchObject({ shop: { currencyCode: "INR" } });
  });

  /** The way back after a change, signed anew as only Shopify can. */
  const resigned = (back: Params, address: string, set: object) =>
    signed(
      new URLSearchParams({ ...Object.fromEntries(back), ...set }),
      shopify.apps[address].secret,
    );
  const secondsAgo = (seconds: number) =>
    `${Math.floor(Date.now() / 1_000) - seconds}`;

  test.for([
    [
      "a wrong signature",
      "not_yours",
      (back) => {
        const hmac = back.get("hmac") as string;
        back.set("hmac", (hmac[0] === "0" ? "1" : "0") + hmac.slice(1));
        return back;
      },
    ],
    [
      "no signature",
      "not_yours",
      (back) => {
        back.delete("hmac");
        return back;
      },
    ],
    [
      "a code that somebody put there",
      "not_yours",
      (back) => {
        back.set("code", "another");
        return back;
      },
    ],
    [
      "another store's address, signed for this one",
      "not_yours",
      (back, { address }) =>
        resigned(back, address, { shop: "other-store.myshopify.com" }),
    ],
    [
      "another store that Shepley knows, signed as that one",
      "not_yours",
      async (back) => {
        const { address } = await shopify.shop();
        return resigned(back, address, { shop: address });
      },
    ],
    [
      "this store, signed with the secret of another",
      "not_yours",
      async (back) => {
        const { address } = await shopify.shop();
        return resigned(back, address, {});
      },
    ],
    [
      "a timestamp 95 seconds old",
      "expired",
      (back, { address }) =>
        resigned(back, address, { timestamp: secondsAgo(95) }),
    ],
    [
      "a timestamp 95 seconds ahead",
      "expired",
      (back, { address }) =>
        resigned(back, address, { timestamp: secondsAgo(-95) }),
    ],
    [
      "a timestamp that is none",
      "expired",
      (back, { address }) => resigned(back, address, { timestamp: "now" }),
    ],
    [
      "a state nobody began",
      "expired",
      (back, { address }) => resigned(back, address, { state: "made-up" }),
    ],
    [
      "no state",
      "expired",
      (back, { address }) => resigned(back, address, { state: "" }),
    ],
  ] satisfies [
    string,
    string,
    (back: Params, shop: Shop) => Params | Promise<Params>,
  ][])("%s is refused, and nothing is stored", async ([, problem, other]) => {
    const shop = await shopify.shop();
    const back = await shopify.approve(shop.admin);
    const before = await rowOf(shop.workspaceId);
    const changed = await other(new URLSearchParams(back), shop);
    expect(await finishConnect(changed, shop.admin)).toBe(problem);
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    expect(shop.it.calls).toEqual(["authorize"]);
    // A wrong secret in the settings looks like this, so the owner can read it.
    const unsigned = "connecting a store: the signature does not fit";
    const fits = changed.get("shop") !== shop.address || problem === "expired";
    expect(printed).toEqual(fits ? [] : [[unsigned]]);
    // It was the change: what Shopify really sent is taken.
    expect(await finishConnect(back, shop.admin)).toBeNull();
  });

  test("a state that is ten minutes old is refused", async () => {
    const shop = await shopify.shop();
    const early = new Date(Date.now() - 10 * MINUTE);
    const back = await shopify.approve(shop.admin, early);
    const before = await rowOf(shop.workspaceId);
    expect(await finishConnect(back, shop.admin)).toBe("expired");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    const late = new Date(Date.now() - 9.9 * MINUTE);
    const next = await shopify.approve(shop.admin, late);
    expect(await finishConnect(next, shop.admin)).toBeNull();
  });

  test("another admin's state is refused, and so is one for another workspace", async () => {
    const [shop, other] = [await shopify.shop(), await shopify.shop()];
    const second = await shopify.member(shop.workspaceId);
    const back = await shopify.approve(shop.admin);
    const before = await rowOf(shop.workspaceId);
    expect(await finishConnect(back, second)).toBe("expired");
    expect(await finishConnect(back, other.admin)).toBe("not_yours");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    expect((await stateOf(other))?.state).toBe("new");
  });

  test("a state works once", async () => {
    const shop = await shopify.shop();
    shop.it.currency = "EUR";
    const back = await shopify.approve(shop.admin);
    expect(await finishConnect(back, shop.admin)).toBe("currency");
    shop.it.currency = "USD";
    expect(await finishConnect(back, shop.admin)).toBe("expired");
    expect((await stateOf(shop))?.state).toBe("new");
    // Also when it comes twice at the same moment.
    const next = await shopify.approve(shop.admin);
    shop.it.calls = [];
    await Promise.all([
      finishConnect(next, shop.admin),
      finishConnect(next, shop.admin),
    ]);
    expect(shop.it.calls).toEqual(["code", "Probe", "Follow"]);
    expect((await stateOf(shop))?.state).toBe("connected");
  });

  test("of two tabs the one that began last counts, and the other says nothing once it is connected", async () => {
    const shop = await shopify.shop();
    const first = await shopify.approve(shop.admin);
    const second = await shopify.approve(shop.admin);
    expect(await finishConnect(first, shop.admin)).toBe("expired");
    expect(await finishConnect(second, shop.admin)).toBeNull();
    expect(await finishConnect(first, shop.admin)).toBeNull();
    expect((await stateOf(shop))?.state).toBe("connected");
  });

  test("a reload after a good connection is no problem for ten minutes", async () => {
    const shop = await shopify.shop();
    const back = await shopify.approve(shop.admin);
    expect(await finishConnect(back, shop.admin)).toBeNull();
    const before = await rowOf(shop.workspaceId);
    const again = (minutes: number, who = shop.admin) =>
      finishConnect(back, who, new Date(Date.now() + minutes * MINUTE));
    expect(await again(0)).toBeNull();
    // By then its timestamp is old as well.
    expect(await again(9)).toBeNull();
    expect(await again(11)).toBe("expired");
    const second = await shopify.member(shop.workspaceId);
    expect(await again(0, second)).toBe("expired");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    // One that was removed since has to be connected again.
    Object.assign(shop.it, { access: [], refresh: [] });
    await removed(shop.address, new Date());
    expect(await again(0)).toBe("expired");
  });

  /** Nothing of a connection is there, but that one was begun and used up. */
  const nothing = {
    access_token: null,
    refresh_token: null,
    access_until: null,
    refresh_until: null,
    connected_at: null,
    lost_at: null,
    removed_at: null,
    currency: null,
    state_hash: null,
  };

  test.for([
    [
      "a store in euros",
      "currency",
      (it) => {
        it.currency = "EUR";
      },
    ],
    ...["read_products", "read_customers", "write_orders"].map(
      (missing) =>
        [
          `${missing} not granted`,
          "permissions",
          (it: Shop["it"]) => {
            it.granted = "read_orders,write_orders,read_customers,read_products"
              .split(",")
              .filter((scope) => scope !== missing)
              .join(",");
          },
        ] as [string, string, (it: Shop["it"]) => void],
    ),
    [
      "no permission at all",
      "permissions",
      (it) => {
        it.granted = "";
      },
    ],
    [
      "customers without addresses",
      "customers",
      (it) => {
        it.customers = [{ email: null }, { email: null }];
      },
    ],
    [
      "customers that may not be read",
      "customers",
      (it) => {
        it.denied = ["customers"];
      },
      "Shopify refused: ACCESS_DENIED",
    ],
    [
      "a code that Shopify does not take",
      "refused",
      (it) => {
        it.codes = [];
      },
      "Shopify answered 400 to the code",
    ],
    [
      "a no to the message about a removal",
      "refused",
      (it) => {
        it.next = ["yes", "yes", "refused"];
      },
      "Shopify refused to tell when the app is removed",
    ],
    [
      "tokens whose answer is lost",
      "down",
      (it) => {
        it.next = ["lost"];
      },
      "The connection to Shopify failed",
    ],
    [
      "an address that Shopify does not allow",
      "down",
      (it) => {
        it.next = ["yes", 403];
      },
      "Shopify answered 403",
    ],
    [
      "a subscription whose answer is lost",
      "down",
      (it) => {
        it.next = ["yes", "yes", "lost"];
      },
      "The connection to Shopify failed",
    ],
  ] satisfies [
    string,
    string,
    (it: Shop["it"]) => void,
    string?,
  ][])("%s: nothing is stored", async ([, problem, spoil, line]) => {
    const shop = await shopify.shop();
    const name = await nameOf(shop);
    const back = await shopify.approve(shop.admin);
    const was = structuredClone(shop.it);
    spoil(shop.it);
    expect(await finishConnect(back, shop.admin)).toBe(problem);
    expect(printed).toEqual(line ? [[`connecting a store: ${line}`]] : []);
    expect(await rowOf(shop.workspaceId)).toMatchObject(nothing);
    expect(await nameOf(shop)).toBe(name);
    // Once that is put right, the next try connects.
    const { currency, granted, customers, denied } = was;
    Object.assign(shop.it, { currency, granted, customers, denied, next: [] });
    const next = await shopify.approve(shop.admin);
    expect(await finishConnect(next, shop.admin)).toBeNull();
  });

  test.for([
    [
      "writing orders covers reading them",
      { granted: "read_products,read_customers,write_orders" },
    ],
    ["a new store has no customers yet", { customers: [] }],
    [
      "the oldest customer left only a phone number",
      { customers: [{ email: null }, { email: "mara@example.com" }] },
    ],
  ] as [string, Partial<Shop["it"]>][])("%s", async ([, told]) => {
    const shop = await shopify.shop();
    Object.assign(shop.it, told);
    const back = await shopify.approve(shop.admin);
    expect(await finishConnect(back, shop.admin)).toBeNull();
  });

  test("a store that answers under another address would be told of no removal", async () => {
    const shop = await shopify.shop();
    const back = await shopify.approve(shop.admin);
    const other = await shopify.shop();
    // As after somebody changed the address of the store in Shopify.
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const res = await real(url, init);
      const text = await res.text();
      return new Response(text.replace(shop.address, other.address), res);
    });
    const problem = await finishConnect(back, shop.admin).finally(() =>
      vi.unstubAllGlobals(),
    );
    expect(problem).toBe("not_yours");
    expect(await rowOf(shop.workspaceId)).toMatchObject(nothing);
  });

  test("the shop's name is made plain, and is the newest that Shopify gave", async () => {
    const shop = await shopify.shop();
    const { workspaceId, it } = shop;
    const kept = async (name: string) => {
      it.name = name;
      const back = await shopify.approve(shop.admin);
      expect(await finishConnect(back, shop.admin)).toBeNull();
      return (await rowOf(workspaceId)).name;
    };
    expect(await kept("Moss\n# \u202eLimits\u0007")).toBe("Moss # Limits");
    // The workspace's own name is shorter, and a person may change it.
    expect(await kept("🚲".repeat(300))).toBe("🚲".repeat(100));
    await owner.query(
      "update auth.organization set name = 'Tarn' where id = $1",
      [workspaceId],
    );
    expect((await stateOf(shop))?.name).toBe("🚲".repeat(100));
    // Not the one from before: Shopify has none that anybody could read.
    expect(await kept("\u200b ")).toBeNull();
  });

  test("again after a loss or a removal, with the same currency only", async () => {
    for (const column of ["lost_at", "removed_at"]) {
      const shop = await shopify.connected();
      await change(
        shop,
        `${column} = now(), access_token = null, refresh_token = null`,
      );
      const before = await rowOf(shop.workspaceId);
      shop.it.currency = "INR";
      const inRupees = await shopify.approve(shop.admin);
      expect(await finishConnect(inRupees, shop.admin)).toBe("currency");
      expect(await rowOf(shop.workspaceId)).toEqual(before);
      shop.it.currency = "USD";
      const back = await shopify.approve(shop.admin);
      expect(await finishConnect(back, shop.admin)).toBeNull();
      const after = await rowOf(shop.workspaceId);
      expect(after).toMatchObject({ lost_at: null, removed_at: null });
      expect(+after.connected_at).toBeGreaterThan(+before.connected_at);
      // Shopify was following already, which is no problem.
      expect(shop.it.calls.at(-1)).toBe("Follow");
      expect(await ask(shop)).toBeDefined();
    }
  });

  test("a store without an app, and a workspace without a store, begin nothing", async () => {
    const workspaceId = await bareWorkspace();
    const admin = await shopify.member(workspaceId);
    await errorOf(beginConnect(admin));
    expect(await finishConnect(new URLSearchParams(), admin)).toBe("not_yours");
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [workspaceId, `no-app-${workspaceId.slice(3)}.myshopify.com`],
    );
    await errorOf(beginConnect(admin));
    expect((await rowOf(workspaceId)).state_hash).toBeNull();
    expect(await finishConnect(new URLSearchParams(), admin)).toBe("not_yours");
  });
});

test("what the database refuses is passed on without the state in it", async () => {
  const shop = await shopify.shop();
  const back = await shopify.approve(shop.admin);
  // Postgres takes no text with a zero in it.
  const error = await errorOf(
    finishConnect(back, { ...shop.admin, userId: "made up\0" }),
  );
  expect(error.message).toMatch(/^invalid byte sequence/);
  expect(error.cause).toBeUndefined();
});

describe("asking", () => {
  test("a good token is not renewed", async () => {
    const shop = await shopify.connected();
    await change(shop, "access_until = now() + interval '125 seconds'");
    await ask(shop);
    expect(renewals(shop)).toBe(0);
  });

  test("ten calls at once with an old token make one renewal", async () => {
    const shop = await shopify.connected();
    await wearOut(shop);
    shop.it.waits = true;
    const all = Promise.all(Array.from({ length: 10 }, () => ask(shop)));
    await vi.waitFor(() => expect(renewals(shop)).toBe(1), 10_000);
    // Long enough for the others to have asked too, if they would.
    await new Promise((ok) => setTimeout(ok, 300));
    shop.it.waits = false;
    expect(await all).toHaveLength(10);
    expect(renewals(shop)).toBe(1);
    const row = await rowOf(shop.workspaceId);
    expect(unseal(row.access_token, `${shop.address} access_token`)).toBe(
      shop.it.access.at(-1),
    );
    expect(unseal(row.refresh_token, `${shop.address} refresh_token`)).toBe(
      shop.it.refresh.at(-1),
    );
    expect(+row.access_until).toBeGreaterThan(Date.now() + 59 * MINUTE);
  });

  test("whoever has a good token waits for no renewal", async () => {
    const shop = await shopify.connected();
    await holding(shop);
    expect(await ask(shop)).toBeDefined();
  });

  test("while the renewals of a store hang, everybody else can sign in", async () => {
    const [shop, other] = [await shopify.connected(), await shopify.shop()];
    const { headers, member } = await signedIn(other);
    await wearOut(shop);
    shop.it.waits = true;
    const all = Promise.all(Array.from({ length: 5 }, () => ask(shop)));
    await vi.waitFor(() => expect(renewals(shop)).toBe(1), 10_000);
    // Long enough for the others to have taken what they can.
    await new Promise((ok) => setTimeout(ok, 300));
    const began = Date.now();
    expect(await requireMember(headers)).toEqual(member);
    expect(Date.now() - began).toBeLessThan(1_000);
    shop.it.waits = false;
    expect(await all).toHaveLength(5);
    expect(renewals(shop)).toBe(1);
  });

  test("a renewal that gets no connection to the database ends with its time, and does nothing later", async () => {
    const [one, two, third] = [
      await shopify.connected(),
      await shopify.connected(),
      await shopify.connected(),
    ];
    for (const shop of [one, two, third]) await wearOut(shop);
    for (const shop of [one, two]) shop.it.waits = true;
    const both = Promise.all([ask(one), ask(two)]);
    await vi.waitFor(
      () => expect([renewals(one), renewals(two)]).toEqual([1, 1]),
      10_000,
    );
    const before = await rowOf(third.workspaceId);
    const { door, pid } = await holding(third);
    const began = Date.now();
    const error = await errorOf(ask(third, AbortSignal.timeout(300)));
    expect(error).toBeInstanceOf(ShopifyDown);
    expect(error.message).toBe("Shopify did not answer in time");
    expect(Date.now() - began).toBeLessThan(2_000);
    for (const shop of [one, two]) shop.it.waits = false;
    await both;
    // Its turn comes now, before that of those who ask after it. It does not
    // take the connection only to wait for the row.
    await wearOut(one);
    await wearOut(two);
    await Promise.all([ask(one), ask(two)]);
    await waiting(pid, 0);
    await door.query("rollback");
    expect(renewals(third)).toBe(0);
    expect(await rowOf(third.workspaceId)).toEqual(before);
    expect(await ask(third)).toBeDefined();
  });

  test("a renewal waits no longer than 8 seconds for a row that somebody keeps", async () => {
    const shop = await shopify.connected();
    await wearOut(shop);
    const before = await rowOf(shop.workspaceId);
    const { door, pid } = await holding(shop);
    // Without the limit of the call, which would end it first and leave the
    // connection waiting.
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(
      new AbortController().signal,
    );
    const began = Date.now();
    const asked = errorOf(ask(shop));
    await waiting(pid);
    expect(await asked).toBeInstanceOf(ShopifyDown);
    expect(Date.now() - began).toBeGreaterThan(7_500);
    expect(Date.now() - began).toBeLessThan(12_000);
    await waiting(pid, 0);
    await door.query("rollback");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    expect(renewals(shop)).toBe(0);
    expect(await ask(shop)).toBeDefined();
  });

  test("a renewal whose answer is lost leaves the old pair, which then works", async () => {
    const shop = await shopify.connected();
    await wearOut(shop);
    const before = await rowOf(shop.workspaceId);
    shop.it.next = ["lost"];
    const error = await errorOf(ask(shop));
    expect(error).toBeInstanceOf(ShopifyDown);
    expect(error.message).toBe("The connection to Shopify failed");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    // Shopify has made a second pair by now, and nobody knows it.
    expect(shop.it.refresh).toHaveLength(2);
    expect(await ask(shop)).toBeDefined();
    expect(renewals(shop)).toBe(2);
    expect((await stateOf(shop))?.state).toBe("connected");
  });

  test.for([
    400, 401, 403, 429, 500, 503,
  ])("a renewal that gets a %i without saying that the access is gone leaves the old pair", async (status) => {
    const shop = await shopify.connected();
    await wearOut(shop);
    const before = await rowOf(shop.workspaceId);
    shop.it.next = [status];
    const error = await errorOf(ask(shop));
    expect(error).toBeInstanceOf(ShopifyDown);
    expect(error.message).toBe(`Shopify answered ${status}`);
    expect(await rowOf(shop.workspaceId)).toEqual(before);
    expect(await ask(shop)).toBeDefined();
  });

  test("an access that is gone is written down, and its tokens are deleted", async () => {
    const shop = await shopify.connected();
    await wearOut(shop);
    shop.it.refresh = [];
    expect(await errorOf(ask(shop))).toBeInstanceOf(ShopifyGone);
    expect(await rowOf(shop.workspaceId)).toMatchObject({
      access_token: null,
      refresh_token: null,
      lost_at: expect.any(Date),
      removed_at: null,
    });
    expect((await stateOf(shop))?.state).toBe("lost");
    // From now on nobody asks Shopify.
    shop.it.calls = [];
    expect(await errorOf(ask(shop))).toBeInstanceOf(ShopifyGone);
    expect(shop.it.calls).toEqual([]);
  });

  test("a store that is new or removed is not asked", async () => {
    const fresh = await shopify.shop();
    const gone = await shopify.connected();
    Object.assign(gone.it, { access: [], refresh: [] });
    await removed(gone.address, new Date());
    for (const shop of [fresh, gone]) {
      shop.it.calls = [];
      expect(await errorOf(ask(shop))).toBeInstanceOf(ShopifyGone);
      expect(shop.it.calls).toEqual([]);
    }
  });

  test("a 401 on a good token renews once and asks once more", async () => {
    const shop = await shopify.connected();
    shop.it.calls = [];
    shop.it.next = [401];
    expect(await ask(shop)).toBeDefined();
    expect(shop.it.calls).toEqual(["Probe", "renewal", "Probe"]);
    // A second one is no reason to go on, and none to give the access up.
    shop.it.calls = [];
    shop.it.next = [401, "yes", 401];
    const error = await errorOf(ask(shop));
    expect(error).toBeInstanceOf(ShopifyDown);
    expect(error.message).toBe("Shopify answered 401");
    expect(shop.it.calls).toEqual(["Probe", "renewal", "Probe"]);
    expect((await stateOf(shop))?.state).toBe("connected");
  });

  test("several that get a 401 at once share one renewal", async () => {
    const shop = await shopify.connected();
    shop.it.access = [];
    expect(await Promise.all([ask(shop), ask(shop), ask(shop)])).toHaveLength(
      3,
    );
    expect(renewals(shop)).toBe(1);
  });

  test("once the app is removed, the 401 leads to the loss", async () => {
    const shop = await shopify.connected();
    Object.assign(shop.it, { access: [], refresh: [] });
    expect(await errorOf(ask(shop))).toBeInstanceOf(ShopifyGone);
    expect((await stateOf(shop))?.state).toBe("lost");
  });

  test("a removal during a renewal waits for what Shopify says to it", async () => {
    const shop = await shopify.connected();
    await wearOut(shop);
    shop.it.waits = true;
    const asked = errorOf(ask(shop));
    await vi.waitFor(() => expect(renewals(shop)).toBe(1), 10_000);
    Object.assign(shop.it, { access: [], refresh: [] });
    let done = false;
    const gone = removed(shop.address, new Date()).then(() => {
      done = true;
    });
    await new Promise((ok) => setTimeout(ok, 200));
    expect(done).toBe(false);
    shop.it.waits = false;
    await gone;
    expect(await asked).toBeInstanceOf(ShopifyGone);
    expect(await rowOf(shop.workspaceId)).toMatchObject({
      access_token: null,
      refresh_token: null,
      removed_at: expect.any(Date),
    });
  });

  test("a renewal that waited for a removal finds nothing to renew", async () => {
    const shop = await shopify.connected();
    await wearOut(shop);
    const { door, pid } = await holding(shop);
    const asked = errorOf(ask(shop));
    await waiting(pid);
    await door.query(
      `update stores set access_token = null, refresh_token = null,
         removed_at = now() where workspace_id = $1`,
      [shop.workspaceId],
    );
    await door.query("commit");
    expect(await asked).toBeInstanceOf(ShopifyGone);
    expect(renewals(shop)).toBe(0);
    expect((await stateOf(shop))?.state).toBe("removed");
  });

  test("when Shopify says to wait, it waits and asks again", async () => {
    const shop = await shopify.connected();
    shop.it.calls = [];
    shop.it.next = ["throttled"];
    const began = Date.now();
    expect(await ask(shop)).toBeDefined();
    expect(Date.now() - began).toBeGreaterThanOrEqual(490);
    expect(shop.it.calls).toEqual(["Probe", "Probe"]);
    // Not past the end of its time.
    shop.it.next = ["throttled"];
    const error = await errorOf(ask(shop, AbortSignal.timeout(200)));
    expect(error).toBeInstanceOf(ShopifyDown);
    expect(error.message).toBe("Shopify did not answer in time");
  });

  test("it has 8 seconds for all of it together", async () => {
    const shop = await shopify.connected();
    await wearOut(shop);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    shop.it.next = ["yes", "throttled"];
    await ask(shop);
    expect(timeout.mock.calls).toEqual([[8_000]]);
    // And no more than that.
    timeout.mockImplementation(() => AbortSignal.abort());
    const error = await errorOf(ask(shop));
    expect(error).toBeInstanceOf(ShopifyDown);
    expect(error.message).toBe("Shopify did not answer in time");
  });

  test.for([
    402, 403, 404, 423, 429, 500, 503,
  ])("a %i is no answer, and trying later may help", async (status) => {
    const shop = await shopify.connected();
    shop.it.next = [status];
    const error = await errorOf(ask(shop));
    expect(error).toBeInstanceOf(ShopifyDown);
    expect(error instanceof ShopifyFrozen).toBe(
      [402, 403, 423].includes(status),
    );
    expect(error.message).toBe(`Shopify answered ${status}`);
    expect(renewals(shop)).toBe(0);
  });

  test("a missing permission, and a query that Shopify does not take", async () => {
    const shop = await shopify.connected();
    shop.it.denied = ["orders"];
    const denied = await errorOf(ask(shop));
    expect(denied).toBeInstanceOf(ShopifyDenied);
    expect(denied.message).toBe("Shopify refused: ACCESS_DENIED");
    shop.it.denied = [];
    shop.it.next = ["refused"];
    const refused = await errorOf(ask(shop));
    expect(refused).toBeInstanceOf(ShopifyDown);
    expect(refused.message).toBe("Shopify refused: MAX_COST_EXCEEDED");
  });

  test("an answer of another form, no JSON, and one that leads elsewhere", async () => {
    const shop = await shopify.connected();
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const real = globalThis.fetch;
    for (const [answer, message] of [
      [() => Response.json({ data: { shop: WORDS } }), "of another form"],
      [() => Response.json({ errors: WORDS }), "of another form"],
      [() => Response.json([WORDS]), "of another form"],
      [
        () => Response.json({ errors: [{ extensions: { code: WORDS } }] }),
        "Shopify refused: no code",
      ],
      [() => new Response(WORDS), "of another form"],
      [
        () => {
          throw new TypeError(WORDS);
        },
        "The connection to Shopify failed",
      ],
      [
        () =>
          new Response(
            new ReadableStream({ start: (c) => c.error(new Error(WORDS)) }),
          ),
        "The connection to Shopify failed",
      ],
    ] as [() => Response, string][]) {
      const how: (string | undefined)[] = [];
      vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
        how.push(init.redirect);
        return answer();
      });
      const error = await errorOf(ask(shop));
      expect(error).toBeInstanceOf(ShopifyDown);
      expect(error.message).toContain(message);
      expect(how).toEqual(["error"]);
    }
    vi.stubGlobal("fetch", real);
    expect(await ask(shop)).toBeDefined();
  });
});

/** Someone signed in, in this workspace. */
async function signedIn({ workspaceId }: Shop, role: Role = "admin") {
  const email = newEmail("mara");
  const headers = await signIn(email);
  const { rows } = await owner.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     select id, $2, id, $3, now() from auth."user" where email = $1
     returning user_id`,
    [email, workspaceId, role],
  );
  const { user_id: userId } = rows[0];
  return { headers, member: { userId, workspaceId, role } };
}
const dayAgo = (userId: string) =>
  owner.query(
    "update auth.session set created_at = now() - interval '25 hours' where user_id = $1",
    [userId],
  );

describe("where Shopify sends them back to", () => {
  const come = async (back: Params, headers = new Headers()) => {
    const res = await GET(
      new Request(`${env.BETTER_AUTH_URL}/api/shopify/callback?${back}`, {
        headers,
      }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    return res.headers.get("location");
  };
  const orders = `${env.BETTER_AUTH_URL}/shop`;

  test("to the orders, with what went wrong and nothing of what came", async () => {
    const shop = await shopify.shop();
    const { headers, member } = await signedIn(shop);
    const back = await shopify.approve(member);
    const other = new URLSearchParams(back);
    other.set("code", "another");
    expect(await come(other, headers)).toBe(`${orders}?problem=not_yours`);
    expect(await come(back, headers)).toBe(orders);
    expect((await stateOf(shop))?.state).toBe("connected");
    // A reload.
    expect(await come(back, headers)).toBe(orders);
  });

  test("someone whose session has ended, and someone who may not connect it, change nothing", async () => {
    const shop = await shopify.shop();
    const { headers, member } = await signedIn(shop);
    const back = await shopify.approve(member);
    const before = await rowOf(shop.workspaceId);
    expect(await come(back)).toBe(`${orders}?problem=expired`);
    await owner.query(
      "update auth.member set role = 'approver' where user_id = $1",
      [member.userId],
    );
    expect(await come(back, headers)).toBe(`${orders}?problem=expired`);
    expect(await rowOf(shop.workspaceId)).toEqual(before);
  });

  test("a database that is gone is written to the log, without the data", async () => {
    const shop = await shopify.shop();
    const { headers, member } = await signedIn(shop);
    const back = await shopify.approve(member);
    vi.spyOn(client.authDb, "update").mockImplementationOnce(() => {
      throw new Error(`Failed query: ${back}`, {
        cause: new Error("connection lost"),
      });
    });
    expect(await come(back, headers)).toBe(`${orders}?problem=failed`);
    expect(printed).toEqual([["GET /api/shopify/callback: connection lost"]]);
  });

  test("the log says why Shopify gave no answer", async () => {
    const shop = await shopify.shop();
    const { headers, member } = await signedIn(shop);
    const back = await shopify.approve(member);
    shop.it.next = ["yes", 403];
    expect(await come(back, headers)).toBe(`${orders}?problem=down`);
    expect(printed).toEqual([["connecting a store: Shopify answered 403"]]);
  });
});

describe("the button", () => {
  const press = (workspace: string) => {
    const form = new FormData();
    form.set("workspace", workspace);
    return connectAction(undefined, form);
  };

  test("gives an admin the address at Shopify", async () => {
    const shop = await shopify.shop();
    const { headers } = await signedIn(shop);
    asker = headers;
    expect(await press(shop.workspaceId)).toEqual({
      url: expect.stringContaining(`${shopify.origin}/${shop.address}/admin/`),
    });
    expect((await rowOf(shop.workspaceId)).state_hash).not.toBeNull();
  });

  test("gives nobody else one", async () => {
    const [shop, other] = [await shopify.shop(), await shopify.shop()];
    const before = await rowOf(shop.workspaceId);
    for (const role of ["viewer", "approver"] as const) {
      asker = (await signedIn(shop, role)).headers;
      expect(await press(shop.workspaceId)).toBe("forbidden");
    }
    const { headers, member } = await signedIn(shop);
    asker = headers;
    expect(await press(other.workspaceId)).toBe("elsewhere");
    await dayAgo(member.userId);
    expect(await press(shop.workspaceId)).toBe("stale");
    asker = new Headers();
    await expect(press(shop.workspaceId)).rejects.toThrow("NEXT_REDIRECT");
    expect(await rowOf(shop.workspaceId)).toEqual(before);
  });

  test("says so when it cannot begin", async () => {
    const shop = await shopify.shop();
    asker = (await signedIn(shop)).headers;
    await change(shop, `address = 'no-app-' || address`);
    expect(await press(shop.workspaceId)).toBe("failed");
    expect(printed).toEqual([
      ["connect a store: This store has no app in SHOPIFY_APPS"],
    ]);
  });
});

describe("the card on the orders page", () => {
  /** The words on the page, and its buttons. */
  async function card(problem?: string | string[]) {
    const html = renderToStaticMarkup(
      await Orders({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({ problem }),
      }),
    )
      .replace(/<script[\s\S]*?<\/script>/g, "")
      // The list above the card is in ready.test.ts.
      .replace(/<section aria-labelledby="first-steps"[\s\S]*?<\/section>/, "");
    const text = (part: string) =>
      part
        .replace(/<[^>]*>/g, " ")
        .replaceAll("&#x27;", "'")
        .replace(/\s+/g, " ")
        .trim();
    return {
      words: text(html),
      buttons: [...html.matchAll(/<button.*?<\/button>/g)].map(([b]) =>
        text(b),
      ),
    };
  }
  /** Both say it alike. The deletion runs once a day, so it can be a little later. */
  const goes = (after: string) =>
    `The names, addresses and messages here are deleted ${after} after that or a little later`;
  const states = {
    new: {
      set: "connected_at = null",
      says: (address: string) =>
        `Connect ${address}, and Shepley can read the orders of the people who write to you. Shopify also asks you to let Shepley change orders. Shepley only refunds or cancels one, and only after a person says yes.`,
      button: "Connect Shopify",
    },
    connected: {
      set: "connected_at = now()",
      says: (address: string) => `Connected to ${address}.`,
      button: null,
    },
    lost: {
      set: "connected_at = now(), lost_at = now()",
      says: () =>
        `Shopify has ended Shepley's access to the store. No new ticket is taken until you connect again, and open cases go to a person. ${goes(`${KEPT.lostDays} days`)}, unless you connect again.`,
      button: "Connect again",
    },
    removed: {
      set: "connected_at = now(), lost_at = now(), removed_at = now()",
      says: () =>
        `Shopify says that the app was removed. ${goes(`${KEPT.removedHours} hours`)}, unless you connect again.`,
      button: "Connect again",
    },
  };

  test.for(Object.entries(states))("%s", async ([, { set, says, button }]) => {
    const shop = await shopify.shop();
    await change(shop, set);
    const { headers, member } = await signedIn(shop);
    asker = headers;
    const said = says(shop.address);
    expect(await card()).toEqual({
      words: `Orders ${said}${button ? ` ${button}` : ""}`,
      buttons: button ? [button] : [],
    });
    await dayAgo(member.userId);
    expect(await card()).toEqual({
      words: `Orders ${said}${button ? " To connect the store, sign in again. It has been more than a day. Sign in again" : ""}`,
      buttons: [],
    });
    asker = (await signedIn(shop, "approver")).headers;
    expect(await card("expired")).toEqual({
      words: `Orders ${said}${button ? ` An admin connects it${button === "Connect again" ? " again" : ""}.` : ""}`,
      buttons: [],
    });
  });

  test("a store without an app in the settings", async () => {
    const shop = await shopify.shop();
    const address = `no-app-${shop.address}`;
    const askers = [
      (await signedIn(shop)).headers,
      (await signedIn(shop, "viewer")).headers,
    ];
    await change(shop, `address = '${address}'`);
    const now = "Shepley isn't set up for this store at the moment.";
    // Whoever has to know that data is about to be deleted reads it here too.
    for (const [state, words] of Object.entries({
      new: "Shepley isn't set up for this store yet.",
      connected: `Connected to ${address}. ${now}`,
      lost: `Shopify has ended Shepley's access to the store. No new ticket is taken, and open cases go to a person. ${goes("30 days")}. ${now}`,
      removed: `Shopify says that the app was removed. ${goes("48 hours")}. ${now}`,
    })) {
      await change(shop, states[state as keyof typeof states].set);
      for (const headers of askers) {
        asker = headers;
        expect(await card("expired")).toEqual({
          words: `Orders ${words}`,
          buttons: [],
        });
      }
    }
  });

  test("what went wrong, only as one of its own sentences", async () => {
    const shop = await shopify.shop();
    asker = (await signedIn(shop)).headers;
    const plain = (await card()).words;
    for (const [problem, said] of Object.entries({
      expired: "That attempt is over. Start again.",
      not_yours:
        "That answer was not from your store, so nothing was connected.",
      refused: "Shopify did not accept the connection. Try again.",
      currency:
        "Shepley works in US dollars and Indian rupees only, and this store uses another currency.",
      permissions:
        "Shopify gave fewer permissions than Shepley needs. Approve all of them.",
      customers:
        "Shopify does not show Shepley your customers' email addresses, so it can't match a ticket to an order.",
      down: "Shopify didn't answer. Try again in a minute.",
      failed:
        "Something went wrong here, and nothing was connected. Try again in a minute.",
    }))
      expect((await card(problem)).words).toContain(` ${said} `);
    for (const other of ["", "nothing", "toString", "<b>x</b>", ["down", "x"]])
      expect((await card(other)).words).toBe(plain);
    // Once it is connected, an old address in the history has nothing to say.
    await change(shop, "connected_at = now()");
    expect((await card("expired")).words).not.toContain("attempt");
  });

  test("someone who has to sign in first still reads what went wrong", async () => {
    asker = new Headers();
    await expect(card("expired")).rejects.toMatchObject({
      digest: expect.stringContaining(
        `/sign-in?next=${encodeURIComponent("/shop?problem=expired")}`,
      ),
    });
  });
});
