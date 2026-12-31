// The policy and limits a case runs under: the versions it was opened with,
// written out from the shop's saved numbers.
import { eq, max } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { cases, limits, policyVersions, stores } from "@/db/schema";
import { type Action, overDefaults } from "@/gate/limits";
import {
  type Amounts,
  type Book,
  builtIn,
  limits as builtInAmounts,
  type Days,
  writeLimits,
  writePolicy,
  writeShop,
} from "./policy";
import { currencyIn, type Store, storeOf } from "./store";

type Versions = Pick<Book, "policyVersion" | "limitsVersion">;

/** The newest versions the shop has saved, or the built-in ones. */
export async function newestVersions(tx: Tx): Promise<Versions> {
  const [policy] = await tx
    .select({ version: max(policyVersions.version) })
    .from(policyVersions);
  const [saved] = await tx
    .select({ version: max(limits.version) })
    .from(limits);
  return {
    policyVersion: policy.version ?? builtIn.policyVersion,
    limitsVersion: saved.version ?? builtIn.limitsVersion,
  };
}

async function policyAt(tx: Tx, version: number) {
  if (version === builtIn.policyVersion)
    return { days: builtIn.days, policy: builtIn.policy };
  const [found] = await tx
    .select({ days: policyVersions.days, clauses: policyVersions.clauses })
    .from(policyVersions)
    .where(eq(policyVersions.version, version));
  if (!found) throw new Error("No such policy version");
  return { days: found.days, policy: writePolicy(found.days, found.clauses) };
}

/** The day counts of one version. */
export const daysOf = async (tx: Tx, version: number): Promise<Days> =>
  (await policyAt(tx, version)).days;

/** The amounts a saved version of the limits holds, and what it always asks about. */
async function limitsAt(tx: Tx, version: number) {
  if (version === builtIn.limitsVersion)
    return { amounts: builtInAmounts, always: [] };
  const [found] = await tx
    .select({ values: limits.values })
    .from(limits)
    .where(eq(limits.version, version));
  if (!found) throw new Error("No such limits version");
  const values = overDefaults(found.values);
  const amount = (a: keyof Amounts) => values[a].maxCents ?? builtInAmounts[a];
  const amounts: Amounts = {
    refund: amount("refund"),
    store_credit: amount("store_credit"),
    replacement: amount("replacement"),
    cancel_order: amount("cancel_order"),
  };
  // The gate never stops a reply for this, so the text must not say it does.
  const always = (
    [
      "refund",
      "store_credit",
      "replacement",
      "return_label",
      "cancel_order",
    ] satisfies Action[]
  ).filter((a) => values[a].alwaysAsk);
  return { amounts, always };
}

async function bookAt(
  tx: Tx,
  v: Versions,
  store: Pick<Store, "name" | "currency"> | null,
): Promise<Book> {
  // Only for a sample shop: the built-in book has its name.
  if (
    !store &&
    v.policyVersion === builtIn.policyVersion &&
    v.limitsVersion === builtIn.limitsVersion
  )
    return builtIn;
  const { days, policy } = await policyAt(tx, v.policyVersion);
  const { amounts, always } = await limitsAt(tx, v.limitsVersion);
  const currency = currencyIn(store);
  return {
    ...v,
    shop: store ? writeShop(store.name, currency) : builtIn.shop,
    currency,
    days,
    policy,
    limits: writeLimits(amounts, currency, days, always),
  };
}

export async function bookOf(tx: Tx, caseId: string): Promise<Book> {
  const [found] = await tx
    .select({
      versions: {
        policyVersion: cases.policyVersion,
        limitsVersion: cases.limitsVersion,
      },
      // In one query: the crew asks for its book at every step.
      // The address is never null, and first: it tells a store from none.
      store: {
        address: stores.address,
        name: stores.name,
        currency: stores.currency,
      },
    })
    .from(cases)
    .leftJoin(stores, eq(stores.workspaceId, cases.workspaceId))
    .where(eq(cases.id, caseId));
  if (!found) throw new Error("No such case");
  return bookAt(tx, found.versions, found.store);
}

export async function newestBook(tx: Tx): Promise<Book> {
  return bookAt(tx, await newestVersions(tx), await storeOf(tx));
}
