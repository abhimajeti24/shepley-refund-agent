import { desc, eq } from "drizzle-orm";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { getRun } from "workflow/api";
import { openCase } from "@/agent/cases";
import { askDetail } from "@/asks/queries";
import type { Member } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { asks, cases, executions, shopActions } from "@/db/schema";
import { answerAsk, startCase, startSampleCase } from "@/flows/start";
import { bareWorkspace, owner } from "../helpers/db";
import { orderAtShopify } from "../helpers/shopify";

// The switch is for every shop there is, so it gets a database of its own. The
// steps run in this process and read the same settings.
const { own, shopify } = await vi.hoisted(async () => {
  const own = await (await import("../helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  const { startShopify } = await import("../helpers/shopify");
  return { own, shopify: await startShopify() };
});
const goOn = () => owner.query("delete from site_stop");
const stop = () =>
  owner.query("insert into site_stop (stopped_at) values (now())");
afterEach(goOn);
afterAll(async () => {
  shopify.close();
  await owner.end();
  await own.drop();
});

const until = <T>(check: () => Promise<T>) =>
  vi.waitFor(check, { timeout: 40_000, interval: 100 });
const ended = (runId: string) =>
  until(async () => expect(await getRun(runId).status).toBe("completed"));

/** What a test sees of a case, and does in it as this member. */
function on(member: Member, caseId: string) {
  const { workspaceId } = member;
  return {
    /** The question that waits, once there is one that is not `before`. */
    asked: (before?: string) =>
      until(() =>
        withWorkspace(workspaceId, async (tx) => {
          const [ask] = await tx
            .select()
            .from(asks)
            .where(eq(asks.caseId, caseId))
            .orderBy(desc(asks.createdAt))
            .limit(1);
          expect(ask?.id).toBeDefined();
          expect(ask.id).not.toBe(before);
          return ask;
        }),
      ),
    approve: async (askId: string) => {
      const detail = await withWorkspace(workspaceId, (tx) =>
        askDetail(tx, askId),
      );
      const proposalHash = detail?.proposal?.hash ?? "";
      return answerAsk(member, askId, { choice: "approve", proposalHash });
    },
    look: () =>
      withWorkspace(workspaceId, async (tx) => {
        const [c] = await tx
          .select({ state: cases.state, reply: cases.reply })
          .from(cases)
          .where(eq(cases.id, caseId));
        return {
          ...c,
          claimed: await tx.$count(executions),
          actions: await tx.$count(shopActions),
        };
      }),
  };
}

test("a store's reply that was approved comes back with its draft, and goes out once the site goes on", async () => {
  const { workspaceId, admin, it: at } = await shopify.ready();
  at.orders = [orderAtShopify()];
  const caseId = await withWorkspace(workspaceId, async (tx) => {
    const id = await openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Torn hat",
      message: "My hat came torn.",
    });
    // A recording with nothing on it: a person is asked at once.
    await tx.update(cases).set({ replay: { turns: [] } });
    return id;
  });
  const s = on(admin, caseId);
  const { runId } = await startCase(workspaceId, caseId, true);
  const first = await s.asked();
  expect(
    await answerAsk(admin, first.id, {
      choice: "change",
      proposal: {
        action: "reply_only",
        orderNumber: null,
        lines: [],
        amountCents: null,
        clauses: [],
        reply: "My own words.",
      },
      seenHash: "",
    }),
  ).toEqual({ ok: true });
  // In the five seconds that a person has to stop it.
  await stop();
  at.calls = [];
  const held = await s.asked(first.id);
  expect(held).toMatchObject({
    rule: "site_stopped",
    question: "Shepley is stopped for all shops right now. Nothing went out.",
    found: [],
    wouldDo: 'Reply without changing anything, and reply: "My own words."',
  });
  expect(held.proposalId).not.toBeNull();
  expect(await s.look()).toMatchObject({ state: "waiting", claimed: 0 });
  expect(await s.approve(held.id)).toMatchObject({
    problem:
      "Shepley is stopped for all shops right now, so nothing was decided. Try again later.",
  });
  expect(at.calls).toEqual([]);

  await goOn();
  expect(await s.approve(held.id)).toEqual({ ok: true });
  await ended(runId);
  expect(await s.look()).toEqual({
    state: "closed",
    reply: "My own words.",
    claimed: 1,
    actions: 0,
  });
});

test("a sample case is played, approved and refunded while the site is stopped", async () => {
  await stop();
  const workspaceId = await bareWorkspace();
  const member = { workspaceId, userId: "u1", role: "approver" as const };
  const made = await startSampleCase(member, "asks");
  if (made === "full") throw new Error("no place");
  const s = on(member, made.caseId);
  const ask = await s.asked();
  expect(ask).toMatchObject({ rule: "late_parcel" });
  expect(await s.approve(ask.id)).toEqual({ ok: true });
  await until(async () =>
    expect(await s.look()).toMatchObject({ state: "closed", actions: 1 }),
  );
});
