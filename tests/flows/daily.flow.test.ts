import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { getRun } from "workflow/api";
import { getWorld } from "workflow/runtime";
import { openCase } from "@/agent/cases";
import { daily } from "@/daily/daily";
import { withWorkspace } from "@/db/client";
import { cases } from "@/db/schema";
import { startCase } from "@/flows/start";
import { placesOf, someone } from "../helpers/customer";
import { owner } from "../helpers/db";

// `daily` works on every store there is, so it gets a database of its own. The
// steps run in this process and read the same settings. What it does with a host
// that hangs or fails is in ../daily.test.ts.
const { own, shopify } = await vi.hoisted(async () => {
  const own = await (await import("../helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  const { startShopify } = await import("../helpers/shopify");
  return { own, shopify: await startShopify() };
});
afterAll(async () => {
  shopify.close();
  await owner.end();
  await own.drop();
});
beforeEach(() => owner.query("delete from auth.rate_limit"));

const until = <T>(check: () => Promise<T>) =>
  vi.waitFor(check, { timeout: 40_000, interval: 100 });
const nothing = { finished: 0, blanked: 0, started: 0, asked: 0, failed: 0 };

/** A connected store, and a ticket of a customer of its own, not started. */
async function store() {
  const who = someone();
  const shop = await shopify.ready();
  const { workspaceId } = shop;
  shop.it.customers = [{ email: who.email, name: who.name }];
  const caseId = await withWorkspace(workspaceId, (tx) =>
    openCase(tx, {
      fromEmail: who.email,
      subject: "My mug",
      message: `Hello, ${who.sentence}. ${who.name}`,
    }),
  );
  const look = async () => {
    const [found] = await withWorkspace(workspaceId, (tx) =>
      tx.select().from(cases).where(eq(cases.id, caseId)),
    );
    return found;
  };
  return {
    ...shop,
    who,
    caseId,
    look,
    waits: () =>
      until(async () => expect((await look()).state).toBe("waiting")),
    /** As if the app had been removed so long ago, and the message came. */
    left: (hours: number) =>
      owner.query(
        `update stores set removed_at = now() - $2 * interval '1 hour',
           access_token = null, refresh_token = null where workspace_id = $1`,
        [workspaceId, hours],
      ),
  };
}

test("the run of a store that left is ended and deleted, and its case blanked", async () => {
  const s = await store();
  const { runId } = await startCase(s.workspaceId, s.caseId, true);
  await s.waits();
  const { runs } = await getWorld();
  expect(await getRun(runId).status).toBe("running");
  expect((await runs.get(runId)).input).toBeDefined();
  await s.left(47);
  expect(await daily(new Date())).toEqual(nothing);
  expect(await getRun(runId).status).toBe("running");

  await s.left(49);
  await owner.query("delete from auth.rate_limit");
  expect(await daily(new Date())).toEqual({ ...nothing, blanked: 1 });
  expect(await s.look()).toMatchObject({ state: "taken_over", message: "" });
  expect(await placesOf(owner, s.who)).toEqual([]);
  expect((await runs.get(runId)).input).toBeUndefined();
  expect((await owner.query("select from auth.closing")).rowCount).toBe(0);
});

// It takes Shopify for away, and tries again three times, 30 seconds apart.
test(
  "a run at work in a case that is blanked brings nothing back, and ends",
  {
    timeout: 180_000,
  },
  async () => {
    const s = await store();
    // It has the customer's address by then, and waits for their name.
    s.it.calls = [];
    s.it.waits = true;
    const { runId } = await startCase(s.workspaceId, s.caseId);
    await until(async () => expect(s.it.calls).toContain("Sender"));
    await s.left(49);
    const { rows } = await withWorkspace(s.workspaceId, (tx) =>
      tx.execute(`select blank_case('${s.caseId}') as done`),
    );
    expect(rows).toEqual([{ done: true }]);
    s.it.waits = false;
    expect(await getRun(runId).returnValue).toBe("gone");
    expect(await placesOf(owner, s.who)).toEqual([]);
  },
);

test("a case whose run never started is started, and goes on to a person", async () => {
  const s = await store();
  await owner.query(
    "update cases set created_at = now() - interval '11 minutes' where id = $1",
    [s.caseId],
  );
  expect(await daily(new Date())).toMatchObject({ started: 1, failed: 0 });
  await s.waits();
  expect((await s.look()).runId).toMatch(/^wrun_/);
});
