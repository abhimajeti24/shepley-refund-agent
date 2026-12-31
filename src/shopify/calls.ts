import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import { env } from "@/lib/env";

// What Shopify sends may name a person or hold a token. So none of it is in an
// error here, but for its status or its code.

/**
 * No usable answer: a lost connection, 8 seconds, 5xx, a frozen store, an
 * address Shopify does not allow. Trying later may help.
 */
export class ShopifyDown extends Error {}
/** Shopify has frozen or locked this store. Only its owner can change that. */
export class ShopifyFrozen extends ShopifyDown {}
/** The access is gone for good. Only connecting again helps. */
export class ShopifyGone extends Error {}
/** A permission is missing. */
export class ShopifyDenied extends Error {}
/**
 * Shopify takes this token no more, and has no word that says it is for good. A
 * new one may help, and after that only time.
 */
export class BadToken extends ShopifyDown {}

export type Ask = <T>(
  query: string,
  variables: Record<string, unknown>,
  shape: z.ZodType<T>,
) => Promise<T>;

/** The app of this store, where the settings have one. */
export const appOf = (address: string) => env.SHOPIFY_APPS?.get(address);
type App = NonNullable<ReturnType<typeof appOf>>;

/** Only for the address of a store that has an app: the settings check its form. */
export const shopifyAt = (address: string, path: string) =>
  `${env.SHOPIFY_API ? `${env.SHOPIFY_API}/${address}` : `https://${address}`}/admin${path}`;

/** For one question of ours, which may take several calls: 8 seconds, or less if `sooner` ends. */
export const inTime = (sooner?: AbortSignal) =>
  AbortSignal.any([AbortSignal.timeout(8_000), ...(sooner ? [sooner] : [])]);

const late = () => new ShopifyDown("Shopify did not answer in time");
/** Waits for this no longer than `signal`. It then goes on, and nobody hears of it. */
export async function within<T>(signal: AbortSignal, work: Promise<T>) {
  const end = signal.aborted ? Promise.resolve() : once(signal, "abort");
  return Promise.race([
    work,
    end.then(() => {
      throw late();
    }),
  ]);
}
const answered = (status: number) => `Shopify answered ${status}`;
const down = (status: number) =>
  new ([402, 403, 423].includes(status) ? ShopifyFrozen : ShopifyDown)(
    answered(status),
  );
const otherForm = () =>
  new ShopifyDown("Shopify sent an answer of another form");

/** One call. `said` is its answer, or undefined where that is no JSON. */
async function send(
  url: string,
  headers: Record<string, string>,
  body: string | URLSearchParams,
  signal: AbortSignal,
): Promise<{ status: number; said: unknown }> {
  let status: number;
  let text: string;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body,
      cache: "no-store",
      // Not followed: it would take a token or a secret along.
      redirect: "error",
      signal,
    });
    status = res.status;
    text = await res.text();
  } catch {
    throw signal.aborted
      ? late()
      : new ShopifyDown("The connection to Shopify failed");
  }
  try {
    return { status, said: JSON.parse(text) };
  } catch {
    return { status, said: undefined };
  }
}

const Tokens = z.object({
  access_token: z.string().min(1),
  /** The permissions, with commas. Read only when a store is connected. */
  scope: z.string().default(""),
  /** In seconds, as the other one. */
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1),
  refresh_token_expires_in: z.number().positive(),
});
export type Tokens = z.infer<typeof Tokens>;

/**
 * A pair of tokens, for the code of a new connection or for the refresh token
 * of the pair before. A clear no comes back as the word Shopify has for it.
 */
export async function tokensFor(
  address: string,
  app: App,
  grant: Record<string, string>,
  signal: AbortSignal,
): Promise<Tokens | { no: string; status: number }> {
  const { status, said } = await send(
    shopifyAt(address, "/oauth/access_token"),
    { accept: "application/json" },
    new URLSearchParams({
      client_id: app.id,
      client_secret: app.secret,
      ...grant,
    }),
    signal,
  );
  if (status === 400 || status === 401) {
    const { data } = z.object({ error: z.string() }).safeParse(said);
    return { no: data?.error ?? "", status };
  }
  if (status !== 200) throw down(status);
  const { data } = Tokens.safeParse(said);
  if (!data) throw otherForm();
  return data;
}

const Answer = z.object({
  /** Not there when Shopify says to wait. */
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        extensions: z.object({ code: z.string().optional() }).optional(),
      }),
    )
    .default([]),
  extensions: z
    .object({
      cost: z.object({
        requestedQueryCost: z.number(),
        throttleStatus: z.object({
          currentlyAvailable: z.number(),
          restoreRate: z.number().positive(),
        }),
      }),
    })
    .optional()
    .catch(undefined),
});

/** One question with this token, asked again for as long as Shopify says to wait. */
export async function ask<T>(
  address: string,
  token: string,
  query: string,
  variables: Record<string, unknown>,
  shape: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  for (;;) {
    const { status, said } = await send(
      shopifyAt(address, "/api/2026-10/graphql.json"),
      { "content-type": "application/json", "x-shopify-access-token": token },
      JSON.stringify({ query, variables }),
      signal,
    );
    if (status === 401) throw new BadToken(answered(status));
    if (status !== 200) throw down(status);
    const { data: answer } = Answer.safeParse(said);
    if (!answer) throw otherForm();
    const codes = answer.errors.map(({ extensions }) => extensions?.code);
    // With something beside it, it may have been done, and nobody may miss that.
    if (codes.includes("THROTTLED") && answer.data == null) {
      const cost = answer.extensions?.cost;
      const { currentlyAvailable = 0, restoreRate = 1 } =
        cost?.throttleStatus ?? {};
      const seconds = cost
        ? (cost.requestedQueryCost - currentlyAvailable) / restoreRate
        : 1;
      // Never at once, and never more than the time there is for all of it.
      const ms = Math.min(Math.max(seconds * 1_000, 100), 8_000);
      await pause(ms, undefined, { signal }).catch(() => {
        throw late();
      });
      continue;
    }
    if (codes.includes("ACCESS_DENIED"))
      throw new ShopifyDenied("Shopify refused: ACCESS_DENIED");
    if (codes.length) {
      const code = codes.find((c) => c && /^\w{1,40}$/.test(c)) ?? "no code";
      throw new ShopifyDown(`Shopify refused: ${code}`);
    }
    const { success, data } = shape.safeParse(answer.data);
    if (!success) throw otherForm();
    return data;
  }
}
