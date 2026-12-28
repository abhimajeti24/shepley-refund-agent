import { z } from "zod";
import type { Currency } from "@/shop/store";
import { appOf, ask, inTime, shopifyAt } from "@/shopify/calls";
import { misfits, rowsOf } from "@/shopify/order";
import {
  ONE_ORDER,
  OneOrder,
  PROBE,
  Probe,
  SENDER,
  Sender,
} from "@/shopify/queries";
import { whyNoStore } from "../test-env";

const KIND = "query Kind { shop { plan { partnerDevelopment } } }";
const Kind = z.object({
  shop: z.object({ plan: z.object({ partnerDevelopment: z.boolean() }) }),
});
const Cost = z.object({
  extensions: z.object({
    cost: z.object({
      requestedQueryCost: z.number(),
      actualQueryCost: z.number().nullable(),
    }),
  }),
});

/**
 * A token for the app's own store. Shopify gives one without anybody pressing
 * Approve where the app and the store are in one organisation, and only there.
 */
async function tokenOf(address: string) {
  const app = appOf(address);
  if (!app) throw new Error("This store has no app in SHOPIFY_APPS.");
  // What fetch throws can name the address, and an answer can hold a token.
  const res = await fetch(shopifyAt(address, "/oauth/access_token"), {
    method: "POST",
    headers: { accept: "application/json" },
    body: new URLSearchParams({
      client_id: app.id,
      client_secret: app.secret,
      grant_type: "client_credentials",
    }),
    redirect: "error",
    signal: inTime(),
  }).catch(() => null);
  if (!res) throw new Error("The connection to Shopify failed.");
  const said = await res.json().catch(() => null);
  const { data } = z.object({ access_token: z.string() }).safeParse(said);
  if (!res.ok || !data)
    throw new Error(`Shopify gave no token. It answered ${res.status}.`);
  return data.access_token;
}

/**
 * Asks the store of SHOPIFY_TEST_STORE what the app asks of a store, with the
 * app's own queries, and looks whether the answers have the form that the app
 * expects. `say` gets what each query costs, how many orders there are and the
 * reasons why Shepley could not work on them, and nothing about anyone.
 */
export async function tryStore(say: (line: string) => void) {
  const why = whyNoStore(process.env);
  if (why) throw new Error(why);
  const address = process.env.SHOPIFY_TEST_STORE as string;
  const token = await tokenOf(address);

  // The app's `ask` keeps what a query costs to itself.
  let cost: z.infer<typeof Cost>["extensions"]["cost"] | undefined;
  const real = globalThis.fetch;
  globalThis.fetch = async (...given) => {
    const res = await real(...given);
    const said = await res
      .clone()
      .json()
      .catch(() => null);
    cost = Cost.safeParse(said).data?.extensions.cost;
    return res;
  };
  let otherForm = false;
  /** Asks the same query with each of these, and gives the answers that fit. */
  async function asked<T>(
    query: string,
    shape: z.ZodType<T>,
    all: Record<string, unknown>[] = [{}],
  ) {
    const name = /^query (\w+)/.exec(query)?.[1];
    const fit: T[] = [];
    let most = 0;
    let charged = 0;
    for (const variables of all) {
      const answer = await ask(
        address,
        token,
        query,
        variables,
        z.unknown(),
        inTime(),
      );
      most = Math.max(most, cost?.requestedQueryCost ?? 0);
      charged = Math.max(charged, cost?.actualQueryCost ?? 0);
      const { data, error } = shape.safeParse(answer);
      if (data !== undefined) fit.push(data);
      // Where it is and what kind of thing was wrong, never what was there.
      for (const issue of error?.issues ?? [])
        say(`${name}: ${issue.path.join(".")}: ${issue.code}`);
    }
    return {
      fit,
      report: () => {
        const wrong = all.length - fit.length;
        otherForm ||= wrong > 0;
        say(
          `${name}: asked ${all.length} ${all.length === 1 ? "time" : "times"}, ${wrong ? `and ${wrong} had another form` : "and every answer has the form"}. Shopify counts ${most} for one at most, and charged ${charged}.`,
        );
      },
    };
  }

  try {
    const kind = await asked(KIND, Kind);
    // Not said, but seen: then it must not go on either.
    if (!kind.fit[0]?.shop.plan.partnerDevelopment)
      throw new Error("This is no development store. Nothing else was asked.");
    kind.report();

    const probe = await asked(PROBE, Probe);
    probe.report();
    const people = probe.fit[0]?.customers.nodes ?? [];
    const emails = people.flatMap(
      (c) => c.defaultEmailAddress?.emailAddress.toLowerCase() ?? [],
    );
    const senders = await asked(
      SENDER,
      Sender,
      emails.map((email) => ({ email })),
    );
    senders.report();
    const ids = senders.fit.flatMap(
      (s) => s.customerByIdentifier?.orders.nodes.map(({ id }) => id) ?? [],
    );
    const orders = await asked(
      ONE_ORDER,
      OneOrder,
      ids.map((id) => ({ id })),
    );
    orders.report();
    if (otherForm) throw new Error("An answer had another form.");
    if (!ids.length)
      throw new Error(
        "No order was found, so the largest query was not tried. Place a test order in the store and run this again.",
      );

    say(`Customers with an address: ${emails.length} of ${people.length}.`);
    const { currencyCode, taxesIncluded } = senders.fit[0].shop;
    const reasons = orders.fit.flatMap(({ order }) =>
      order
        ? [
            rowsOf(order, { currency: currencyCode as Currency, taxesIncluded })
              .order.misfit ?? [],
          ]
        : [],
    );
    const fine = reasons.filter((r) => !r.length).length;
    say(`Orders: ${reasons.length}. Shepley can work on ${fine}.`);
    const counted = misfits.flatMap((m) => {
      const n = reasons.filter((r) => r.includes(m)).length;
      return n ? [`${m} ${n}`] : [];
    });
    if (counted.length) say(`Reasons why not: ${counted.join(", ")}.`);
  } finally {
    globalThis.fetch = real;
  }
}
