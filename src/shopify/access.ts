import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Member } from "@/auth/guard";
import { organization } from "@/db/auth-schema";
import {
  type AuthTx,
  authDb,
  authTransaction,
  renewalTransaction,
} from "@/db/client";
import { stores } from "@/db/schema";
import { env } from "@/lib/env";
import { dropData, logError } from "@/lib/log";
import { shopName } from "@/shop/clause";
import {
  type Ask,
  appOf,
  ask,
  BadToken,
  inTime,
  ShopifyDenied,
  ShopifyDown,
  ShopifyGone,
  shopifyAt,
  type Tokens,
  tokensFor,
  within,
} from "./calls";
import { tellSoon } from "./lost";
import { FOLLOW, Follow, PROBE, Probe, STILL, Still } from "./queries";
import { seal, unseal } from "./seal";
import { isShopifysWayBack } from "./signed";

// The tokens of a store and the state of a connection that was begun are read
// and written only here, as the sign-in role. The app's own role cannot.

export type ConnectProblem =
  | "expired"
  | "not_yours"
  | "refused"
  | "currency"
  | "permissions"
  | "customers"
  | "down"
  | "failed";

/** What the page does not say, as the owner may have to do something. */
const log = (why: unknown) => logError("connecting a store", why);

const MINUTE = 60_000;
/** How long an admin has to approve, and for how long a reload is no problem. */
const TO_APPROVE = 10 * MINUTE;
/** Writing too, so that a shop does not have to approve twice. */
const SCOPES = [
  "read_orders",
  "write_orders",
  "read_customers",
  "read_products",
];

const siteAt = (path: string) => new URL(path, env.BETTER_AUTH_URL).href;
const hashOf = (state: string) =>
  createHash("sha256").update(state).digest("hex");
const ofShop = (workspaceId: string) => eq(stores.workspaceId, workspaceId);
/** What each token is sealed for: this store, and its own column. */
const about = (address: string, column: "access_token" | "refresh_token") =>
  `${address} ${column}`;

/** A pair as the row holds it, from the moment it was asked for. */
const kept = (address: string, tokens: Tokens, asked: Date) => ({
  accessToken: seal(tokens.access_token, about(address, "access_token")),
  refreshToken: seal(tokens.refresh_token, about(address, "refresh_token")),
  accessUntil: new Date(+asked + tokens.expires_in * 1_000),
  refreshUntil: new Date(+asked + tokens.refresh_token_expires_in * 1_000),
});
const deleted = { accessToken: null, refreshToken: null };

/**
 * The address at Shopify to send this admin to. Whoever calls this has checked
 * that they are one, and signed in lately. The newest one begun counts.
 */
export async function beginConnect(
  member: Member,
  now = new Date(),
): Promise<string> {
  const [store] = await authDb
    .select({ address: stores.address })
    .from(stores)
    .where(ofShop(member.workspaceId))
    .catch(dropData);
  if (!store) throw new Error("This workspace has no store");
  const app = appOf(store.address);
  if (!app) throw new Error("This store has no app in SHOPIFY_APPS");
  const state = randomBytes(32).toString("base64url");
  await authDb
    .update(stores)
    .set({
      stateHash: hashOf(state),
      stateBy: member.userId,
      stateUntil: new Date(+now + TO_APPROVE),
    })
    .where(ofShop(member.workspaceId))
    .catch(dropData);
  const asked = new URLSearchParams({
    client_id: app.id,
    scope: SCOPES.join(),
    redirect_uri: siteAt("/api/shopify/callback"),
    state,
  });
  return `${shopifyAt(store.address, "/oauth/authorize")}?${asked}`;
}

/** Reads what Shopify sent back. Null when the store is connected. */
export async function finishConnect(
  params: URLSearchParams,
  member: Member,
  now = new Date(),
): Promise<ConnectProblem | null> {
  const [store] = await authDb
    .select({
      address: stores.address,
      currency: stores.currency,
      accessToken: stores.accessToken,
      connectedAt: stores.connectedAt,
      stateBy: stores.stateBy,
    })
    .from(stores)
    .where(ofShop(member.workspaceId))
    .catch(dropData);
  const app = store && appOf(store.address);
  if (!app || params.get("shop") !== store.address) return "not_yours";
  if (!isShopifysWayBack(params, app.secret)) {
    // A wrong secret in the settings looks just like this.
    log("the signature does not fit");
    return "not_yours";
  }

  // Whoever has just connected it loads the page again that Shopify sent them
  // to. That is no problem, though nothing in its address works any more.
  const tooLate =
    store.accessToken &&
    store.stateBy === member.userId &&
    store.connectedAt &&
    +now - +store.connectedAt < TO_APPROVE
      ? null
      : "expired";
  const seconds = Number(params.get("timestamp"));
  // Turned around, so that one that is no number is refused.
  if (!(Math.abs(+now / 1_000 - seconds) <= 90)) return tooLate;
  // In one statement, so that it works once.
  const [taken] = await authDb
    .update(stores)
    .set({ stateHash: null, stateUntil: null })
    .where(
      and(
        ofShop(member.workspaceId),
        eq(stores.stateHash, hashOf(params.get("state") ?? "")),
        eq(stores.stateBy, member.userId),
        gt(stores.stateUntil, now),
      ),
    )
    .returning({ address: stores.address })
    .catch(dropData);
  if (!taken) return tooLate;

  try {
    return await connect(store, app, params.get("code") ?? "", member, now);
  } catch (e) {
    const denied = e instanceof ShopifyDenied;
    if (!denied && !(e instanceof ShopifyDown)) throw e;
    log(e);
    // All permissions are there by then. So Shopify keeps the customers' data
    // from this app or from this plan of the store.
    return denied ? "customers" : "down";
  }
}

/** Makes tokens of the code, looks whether they are enough, and only then stores them. */
async function connect(
  { address, currency }: { address: string; currency: string | null },
  app: NonNullable<ReturnType<typeof appOf>>,
  code: string,
  member: Member,
  now: Date,
): Promise<ConnectProblem | null> {
  const tokens = await tokensFor(
    address,
    app,
    { code, expiring: "1" },
    inTime(),
  );
  if ("no" in tokens) {
    log(`Shopify answered ${tokens.status} to the code`);
    return "refused";
  }
  const granted = tokens.scope.split(",").map((scope) => scope.trim());
  // Shopify leaves out reading where writing was granted.
  const has = (scope: string) =>
    granted.includes(scope) ||
    granted.includes(scope.replace("read_", "write_"));
  if (!SCOPES.every(has)) return "permissions";

  const { shop, customers } = await ask(
    address,
    tokens.access_token,
    PROBE,
    {},
    Probe,
    inTime(),
  );
  // Its address was changed in Shopify. Messages would come from the new one,
  // so nobody would hear that the app was removed.
  if (shop.myshopifyDomain !== address) return "not_yours";
  const { currencyCode } = shop;
  if (currencyCode !== "USD" && currencyCode !== "INR") return "currency";
  // What is stored here is in the currency from before.
  if (currency && currency !== currencyCode) return "currency";
  const people = customers.nodes;
  if (people.length && !people.some((one) => one.defaultEmailAddress))
    return "customers";

  const { webhookSubscriptionCreate: followed } = await ask(
    address,
    tokens.access_token,
    FOLLOW,
    { uri: siteAt("/api/shopify/webhooks") },
    Follow,
    inTime(),
  );
  // Shopify has no code for the one that says it does so already.
  const already = /already been taken/i;
  if (followed.userErrors.some(({ message }) => !already.test(message))) {
    log("Shopify refused to tell when the app is removed");
    return "refused";
  }

  await authTransaction(async (tx) => {
    // The workspace first, the order in which deleting one takes them.
    await tx
      .update(organization)
      .set({ name: [...shop.name].slice(0, 60).join("").trim() })
      .where(eq(organization.id, member.workspaceId));
    await tx
      .update(stores)
      .set({
        ...kept(address, tokens, now),
        currency: currencyCode,
        name: shopName(shop.name),
        connectedAt: now,
        lostAt: null,
        removedAt: null,
        lostToldAt: null,
        lostToldTo: null,
      })
      .where(ofShop(member.workspaceId));
  }).catch(dropData);
  return null;
}

const tokensIn = (db: typeof authDb | AuthTx, workspaceId: string) =>
  db
    .select({
      address: stores.address,
      accessToken: stores.accessToken,
      refreshToken: stores.refreshToken,
      accessUntil: stores.accessUntil,
    })
    .from(stores)
    .where(ofShop(workspaceId));
type Row = Awaited<ReturnType<typeof tokensIn>>[number];

/** The token to ask with, or null when it is due. Throws where there is none. */
function goodIn(row: Row | undefined, refused?: string): string | null {
  if (!row?.accessToken || !row.refreshToken)
    throw new ShopifyGone("This store is not connected");
  const token = unseal(row.accessToken, about(row.address, "access_token"));
  const left = +(row.accessUntil ?? 0) - Date.now();
  return left >= 2 * MINUTE && token !== refused ? token : null;
}

/**
 * A token that is good for two more minutes, and not the one that Shopify
 * refused. `lost` is called by the one who writes down that the access is gone.
 */
async function tokenOf(
  workspaceId: string,
  signal: AbortSignal,
  refused?: string,
  lost = tellSoon,
): Promise<{ address: string; token: string }> {
  const [row] = await tokensIn(authDb, workspaceId).catch(dropData);
  const good = goodIn(row, refused);
  const { address } = row;
  if (good) return { address, token: good };
  const app = appOf(address);
  if (!app) throw new ShopifyDown("This store has no app in SHOPIFY_APPS");

  // One at a time for each store: whoever waited finds the new token. The row
  // stays locked while Shopify is asked, which ends with the time of `signal`.
  const renewal = renewalTransaction(async (tx) => {
    // The connection came too late, and nobody waits for this any more.
    signal.throwIfAborted();
    // Nor may it wait for the row for longer than a call lasts.
    await tx.execute(sql`select set_config('lock_timeout', '8000', true)`);
    const [now] = await tokensIn(tx, workspaceId).for("update");
    const renewed = goodIn(now, refused);
    if (renewed) return renewed;
    const asked = new Date();
    const tokens = await tokensFor(
      address,
      app,
      {
        grant_type: "refresh_token",
        refresh_token: unseal(
          now.refreshToken as string,
          about(address, "refresh_token"),
        ),
      },
      signal,
    );
    if (!("no" in tokens)) {
      await tx
        .update(stores)
        .set(kept(address, tokens, asked))
        .where(ofShop(workspaceId));
      return tokens.access_token;
    }
    // Anything else leaves the old pair, which Shopify goes on taking until the
    // new one is used.
    if (tokens.no !== "invalid_grant")
      throw new BadToken(`Shopify answered ${tokens.status}`);
    await tx
      .update(stores)
      .set({ ...deleted, lostAt: asked })
      .where(ofShop(workspaceId));
    return null;
  }).catch((e) =>
    // It waited too long for the row.
    e.cause?.code === "55P03"
      ? Promise.reject(new ShopifyDown("Another renewal took too long"))
      : dropData(e),
  );
  // Also when nobody waits for the renewal any more.
  renewal.then(
    (token) => token ?? lost(workspaceId),
    () => {},
  );
  const token = await within(signal, renewal);
  // Not in there, where it would undo what was written down.
  if (!token) throw new ShopifyGone("Shopify refused: invalid_grant");
  return { address, token };
}

/** Asks Shopify as this workspace's store, renewing the access when it has to. */
export function asking(workspaceId: string, signal?: AbortSignal): Ask {
  return async (query, variables, shape) => {
    const time = inTime(signal);
    const { address, token } = await tokenOf(workspaceId, time);
    try {
      return await ask(address, token, query, variables, shape, time);
    } catch (e) {
      if (!(e instanceof BadToken)) throw e;
    }
    const next = await tokenOf(workspaceId, time, token);
    return ask(address, next.token, query, variables, shape, time);
  };
}

/** The token of this row, or null where there is none that we can read. */
function readable(row: { address: string; accessToken: string | null }) {
  try {
    return (
      row.accessToken &&
      unseal(row.accessToken, about(row.address, "access_token"))
    );
  } catch {
    // Sealed with another SHOPIFY_TOKEN_KEY. The shop then has to remove the
    // app and connect again, and only hearing of the first makes way for that.
    return null;
  }
}

/**
 * Shopify says that the app was removed at this moment. Neither the moment nor
 * what the message is about is signed, so it counts only when Shopify refuses
 * our access too, and from now. Throws while it does not, or nobody can say:
 * Shopify then sends it again. It wants an answer within 5 seconds.
 */
export async function removed(address: string, at: Date): Promise<void> {
  const signal = AbortSignal.timeout(3_000);
  const [store] = await authDb
    .select({
      address: stores.address,
      workspaceId: stores.workspaceId,
      accessToken: stores.accessToken,
      connectedAt: stores.connectedAt,
    })
    .from(stores)
    .where(eq(stores.address, address))
    .catch(dropData);
  // Never connected, or connected again since.
  if (!store?.connectedAt || store.connectedAt > at) return;
  const connectedAt = +store.connectedAt;
  const token = readable(store);
  if (token && !(await refuses(store, token, signal)))
    throw new ShopifyDown("The access still works");
  const isNew = await authTransaction(async (tx) => {
    // With the 3 seconds above it stays below Shopify's 5.
    await tx.execute(sql`select set_config('lock_timeout', '1000', true)`);
    const [now] = await tx
      .select({
        accessToken: stores.accessToken,
        connectedAt: stores.connectedAt,
        removedAt: stores.removedAt,
      })
      .from(stores)
      .where(ofShop(store.workspaceId))
      .for("update");
    // Sent again, it does not move the time. Nor does it end a connection that
    // was made while Shopify was asked.
    if (!now?.connectedAt || now.removedAt || +now.connectedAt !== connectedAt)
      return false;
    // Another question renewed the pair in the meantime, so it works.
    if (now.accessToken && now.accessToken !== store.accessToken)
      throw new ShopifyDown("The access still works");
    await tx
      .update(stores)
      .set({ ...deleted, removedAt: new Date() })
      .where(ofShop(store.workspaceId));
    return true;
  }).catch(dropData);
  if (isNew) tellSoon(store.workspaceId);
}

/**
 * Whether Shopify takes neither this token nor the one that renews it. A
 * renewal refused in any words is enough here, as Shopify also said that the
 * app is gone. Throws when that is not clear.
 */
async function refuses(
  { address, workspaceId }: { address: string; workspaceId: string },
  token: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    await ask(address, token, STILL, {}, Still, signal);
    return false;
  } catch (e) {
    if (!(e instanceof BadToken)) throw e;
  }
  try {
    // No mail yet: `removed` sends the one that says why.
    await tokenOf(workspaceId, signal, token, () => {});
    return false;
  } catch (e) {
    if (e instanceof ShopifyGone || e instanceof BadToken) return true;
    throw e;
  }
}
