import type Anthropic from "@anthropic-ai/sdk";
import { desc, eq } from "drizzle-orm";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { getRun } from "workflow/api";
import { openCase } from "@/agent/cases";
import { askDetail } from "@/asks/queries";
import type { Member } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { asks, caseEvents, cases, executions, shopActions } from "@/db/schema";
import { answerAsk, startCase, startSampleCase } from "@/flows/start";
import { crew, drafts } from "../helpers/crew";
import { bareWorkspace, owner } from "../helpers/db";
import { plain } from "../helpers/shopify";

// The switch is for every shop there is, so it gets a database of its own. The
// steps run in this process and read the same settings.
const { own, shopify } = await vi.hoisted(async () => {
  const own = await (await import("../helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls, {
    // As where a model is connected. None is ever asked here: a case without a
    // recording runs only while the site is stopped. Should one be asked all the
    // same, the key is made up, and the address leads nowhere on this computer.
    LIVE_MODEL: "on",
    ANTHROPIC_API_KEY: "made-up",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
  });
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

/** A connected store, and a ticket with this recording, or none. */
async function ticket(turns: Anthropic.Message[] | null) {
  const { workspaceId, admin, it: at } = await shopify.ready();
  at.orders = [plain()];
  const caseId = await withWorkspace(workspaceId, (tx) =>
    openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Torn hat",
      message: "My hat came torn.",
    }),
  );
  /** Whether a run plays this from now on, or needs a model. */
  const record = (turns: Anthropic.Message[] | null) =>
    withWorkspace(workspaceId, (tx) =>
      tx.update(cases).set({ replay: turns && { turns } }),
    );
  await record(turns);
  const no = (askId: string) =>
    answerAsk(admin, askId, { choice: "decline", reason: "Try again." });
  const turnsPlayed = () =>
    withWorkspace(workspaceId, (tx) =>
      tx.$count(caseEvents, eq(caseEvents.kind, "model_turn")),
    );
  return { workspaceId, admin, at, caseId, record, no, turnsPlayed };
}
const AI_STOPPED = {
  rule: "ai_stopped",
  question:
    "Shepley's AI was stopped when this case came to it, so this one is yours.",
  proposalId: null,
};

test("a store's reply that was approved comes back with its draft, and goes out once the site goes on", async () => {
  // A recording with nothing on it: a person is asked at once.
  const { workspaceId, admin, at, caseId } = await ticket([]);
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
    question:
      "Shepley was stopped for all shops before this went out. Nothing went out.",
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

test("what staff did in Shopify themselves closes its case while the site is stopped", async () => {
  const { workspaceId, admin, at, caseId } = await ticket(
    crew({
      action: "replacement",
      orderNumber: 1007,
      lines: [{ lineId: "100702", quantity: 1 }],
      amountCents: null,
      clauses: ["4.1"],
      reply: "A new hat is on its way.",
    }),
  );
  const s = on(admin, caseId);
  const { runId } = await startCase(workspaceId, caseId, true);
  const ask = await s.asked();
  await stop();
  at.calls = [];
  expect(await s.approve(ask.id)).toEqual({ ok: true });
  await ended(runId);
  expect(at.calls).toEqual([]);
  expect(await s.look()).toEqual({
    state: "closed",
    reply: "A new hat is on its way.",
    claimed: 1,
    actions: 1,
  });
});

test("a case that met the stopped AI goes back to the crew once the site goes on", async () => {
  await stop();
  const t = await ticket(null);
  const s = on(t.admin, t.caseId);
  await startCase(t.workspaceId, t.caseId, true);
  const first = await s.asked();
  expect(first).toMatchObject(AI_STOPPED);
  // While the stop holds, a no leads to the same question.
  expect(await t.no(first.id)).toEqual({ ok: true });
  const again = await s.asked(first.id);
  expect(again).toMatchObject(AI_STOPPED);
  expect(await t.turnsPlayed()).toBe(0);

  await t.record(crew());
  await goOn();
  expect(await t.no(again.id)).toEqual({ ok: true });
  const drafted = await s.asked(again.id);
  expect(drafted).toMatchObject({ rule: "real_shop" });
  expect(drafted.proposalId).not.toBeNull();
  expect(await t.turnsPlayed()).toBe(crew().length);
});

test("nor does a no to what the stop held back tie the case to a person", async () => {
  const t = await ticket(crew());
  const s = on(t.admin, t.caseId);
  await startCase(t.workspaceId, t.caseId, true);
  const first = await s.asked();
  expect(await s.approve(first.id)).toEqual({ ok: true });
  await stop();
  const held = await s.asked(first.id);
  expect(held).toMatchObject({ rule: "site_stopped" });
  await t.record(null);
  expect(await t.no(held.id)).toEqual({ ok: true });
  const unread = await s.asked(held.id);
  expect(unread).toMatchObject(AI_STOPPED);

  await t.record([...crew(), ...drafts()]);
  await goOn();
  expect(await t.no(unread.id)).toEqual({ ok: true });
  const drafted = await s.asked(unread.id);
  // The crew drafted a reply again, and the gate keeps the no to the first one.
  expect(drafted).toMatchObject({ rule: "declined" });
  expect(drafted.proposalId).not.toBeNull();
  expect(await t.turnsPlayed()).toBe(crew().length + drafts().length);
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
