import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { openCase } from "@/agent/cases";
import { withWorkspace } from "@/db/client";
import { cases, limits, policyVersions } from "@/db/schema";
import { bookOf, newestBook } from "@/shop/book";
import {
  builtIn,
  limits as builtInAmounts,
  builtInDays,
  quoteFits,
  writeLimits,
  writePolicy,
} from "@/shop/policy";
import { bareWorkspace, owner } from "./helpers/db";

const days = { ...builtInDays, returnDays: 45, priceClaimDays: 21 };
const clause = "Gift cards are final.";

const savePolicy = (
  ws: string,
  version: number,
  returnDays = days.returnDays,
) =>
  withWorkspace(ws, (tx) =>
    tx.insert(policyVersions).values({
      workspaceId: ws,
      version,
      days: { ...days, returnDays },
      clauses: [clause],
      author: "u1",
    }),
  );
const saveLimits = (ws: string, version: number, refund: number) =>
  withWorkspace(ws, (tx) =>
    tx.insert(limits).values({
      workspaceId: ws,
      version,
      values: {
        refund: { maxCents: refund, alwaysAsk: false },
        return_label: { maxCents: null, alwaysAsk: true },
        // The gate never stops a reply for this, so the text leaves it out.
        reply_only: { maxCents: null, alwaysAsk: true },
      },
      author: "u1",
    }),
  );
const open = (ws: string, recorded?: boolean) =>
  withWorkspace(ws, (tx) =>
    openCase(
      tx,
      { fromEmail: "c1@example.com", subject: "Hi", message: "Hello" },
      undefined,
      recorded,
    ),
  );
const book = (ws: string, caseId: string) =>
  withWorkspace(ws, (tx) => bookOf(tx, caseId));
const stamped = (ws: string, caseId: string) =>
  withWorkspace(ws, async (tx) => {
    const [found] = await tx
      .select({
        policyVersion: cases.policyVersion,
        limitsVersion: cases.limitsVersion,
      })
      .from(cases)
      .where(eq(cases.id, caseId));
    return found;
  });

/** What versions 2 of the policy and 1 of the limits say. */
const saved = {
  policyVersion: 2,
  limitsVersion: 1,
  shop: "Tarn & Field, an online outdoor shop",
  currency: "USD",
  days,
  policy: writePolicy(days, [clause]),
  limits: writeLimits({ ...builtInAmounts, refund: 1250 }, "USD", days, [
    "return_label",
  ]),
};

describe.concurrent("the book a case runs under", () => {
  test("a new shop's is the built-in one", async () => {
    const ws = await bareWorkspace();
    expect(await book(ws, await open(ws))).toEqual(builtIn);
    expect(await withWorkspace(ws, newestBook)).toEqual(builtIn);
  });

  test("a case keeps the versions it was opened with", async () => {
    const ws = await bareWorkspace();
    await savePolicy(ws, 2);
    await saveLimits(ws, 1, 1250);
    const caseId = await open(ws);
    expect(await stamped(ws, caseId)).toEqual({
      policyVersion: 2,
      limitsVersion: 1,
    });
    expect(await book(ws, caseId)).toEqual(saved);
    expect(await withWorkspace(ws, newestBook)).toEqual(saved);

    await savePolicy(ws, 3, 60);
    await saveLimits(ws, 2, 500);
    expect(await book(ws, caseId)).toEqual(saved);
    expect(await withWorkspace(ws, newestBook)).toMatchObject({
      policyVersion: 3,
      limitsVersion: 2,
    });
  });

  test("a saved policy over the built-in limits lends them its days", async () => {
    const ws = await bareWorkspace();
    await savePolicy(ws, 2);
    expect(await book(ws, await open(ws))).toEqual({
      ...saved,
      limitsVersion: 0,
      limits: writeLimits(builtInAmounts, "USD", days),
    });
  });

  test("saved limits under the built-in policy keep its days", async () => {
    const ws = await bareWorkspace();
    await saveLimits(ws, 1, 1250);
    expect(await book(ws, await open(ws))).toEqual({
      ...builtIn,
      limitsVersion: 1,
      limits: writeLimits(
        { ...builtInAmounts, refund: 1250 },
        "USD",
        builtInDays,
        ["return_label"],
      ),
    });
  });

  test("a recorded case runs under the built-in one, whatever the shop saved", async () => {
    const ws = await bareWorkspace();
    await savePolicy(ws, 2);
    await saveLimits(ws, 1, 1250);
    const caseId = await open(ws, true);
    expect(await stamped(ws, caseId)).toEqual({
      policyVersion: 1,
      limitsVersion: 0,
    });
    expect(await book(ws, caseId)).toEqual(builtIn);
  });

  test("a case written without the columns, as old code does, gets the built-in one", async () => {
    const ws = await bareWorkspace();
    await savePolicy(ws, 2);
    await owner.query(
      `insert into cases (workspace_id, id, from_email, subject, message, state)
       values ($1, 'case1', 'c1@example.com', 'Hi', 'Hello', 'working')`,
      [ws],
    );
    expect(await book(ws, "case1")).toEqual(builtIn);
  });

  test("a store is never told of as the sample shop, whatever it sells in and has saved", async () => {
    const ws = await bareWorkspace();
    // Never connected, so nobody knows its name or its currency.
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [ws, `example-store-${ws.slice(3)}.myshopify.com`],
    );
    const caseId = await open(ws);
    const both = async () => [
      await book(ws, caseId),
      await withWorkspace(ws, newestBook),
    ];
    const none = {
      ...builtIn,
      shop: "an online shop that sells in US dollars",
    };
    expect(await both()).toEqual([none, none]);
    const set = (what: string) =>
      owner.query(`update stores set ${what} where workspace_id = $1`, [ws]);
    await set("currency = 'USD'");
    expect(await both()).toEqual([none, none]);
    await set("name = 'Moss Bikes'");
    const named = {
      ...builtIn,
      shop: "Moss Bikes, an online shop that sells in US dollars",
    };
    expect(await both()).toEqual([named, named]);
    await savePolicy(ws, 2);
    await saveLimits(ws, 1, 1250);
    expect(await book(ws, await open(ws))).toEqual({
      ...saved,
      shop: named.shop,
    });
  });

  test("a store of rupees has the numbers of its versions in rupees, from the first case on", async () => {
    const ws = await bareWorkspace();
    await owner.query(
      `insert into stores (workspace_id, address, currency)
       values ($1, $2, 'INR')`,
      [ws, `example-store-${ws.slice(3)}.myshopify.com`],
    );
    const first = await open(ws);
    const start = {
      ...builtIn,
      shop: "an online shop that sells in Indian rupees",
      currency: "INR",
      limits: builtIn.limits.replaceAll("$", "₹"),
    };
    expect(start.limits).toContain("\n- Refund: ₹100\n");
    expect(await book(ws, first)).toEqual(start);
    expect(await withWorkspace(ws, newestBook)).toEqual(start);
    await savePolicy(ws, 2);
    await saveLimits(ws, 1, 12_345_650);
    const then = await book(ws, await open(ws));
    expect(then).toMatchObject({ limitsVersion: 1, currency: "INR" });
    // Without commas, as the crew has to quote it word for word.
    expect(then.limits).toContain("\n- Refund: ₹123456.50\n");
    expect(then.limits).not.toContain("$");
    expect(quoteFits("Limits", "Refund: ₹123456.50", then)).toBe(true);
    expect(quoteFits("Limits", "Refund: ₹12345", then)).toBe(false);
    expect(quoteFits("Limits", "Refund: $123456.50", then)).toBe(false);
    expect(await book(ws, first)).toEqual(start);
  });
});
