import { desc, eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { openCase } from "@/agent/cases";
import { limitsMicros } from "@/agent/cost";
import type { Member } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { asks, caseEvents, cases } from "@/db/schema";
import { answerAsk, startCase } from "@/flows/start";
import { crew } from "../helpers/crew";
import { bareWorkspace, owner } from "../helpers/db";
import { book, booked, onTeam } from "../helpers/model-server";
import { plain } from "../helpers/shopify";

// One limit is for all shops there are, so this gets a database of its own. The
// steps run in this process and read the same settings, so they ask the
// stand-in for the model on this computer.
const { own, model, shopify } = await vi.hoisted(async () => {
  const own = await (await import("../helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  const { startModel } = await import("../helpers/model-server");
  const { startShopify } = await import("../helpers/shopify");
  return { own, model: await startModel(), shopify: await startShopify() };
});
beforeEach(() => {
  model.asked = [];
  model.replies = [];
});
afterAll(async () => {
  model.close();
  shopify.close();
  await owner.end();
  await own.drop();
});

/** Starts a ticket here, and gives what a test does with it. */
async function ticket(member: Member) {
  const { workspaceId } = member;
  const caseId = await withWorkspace(workspaceId, (tx) =>
    openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Torn hat",
      message: "My hat came torn.",
    }),
  );
  await startCase(workspaceId, caseId, true);
  return {
    no: (askId: string) =>
      answerAsk(member, askId, { choice: "decline", reason: "Try again." }),
    /** The question that waits, once there is one that is not `before`. */
    asked: (before?: string) =>
      vi.waitFor(
        () =>
          withWorkspace(workspaceId, async (tx) => {
            const [c] = await tx
              .select({ state: cases.state })
              .from(cases)
              .where(eq(cases.id, caseId));
            const [ask] = await tx
              .select()
              .from(asks)
              .where(eq(asks.caseId, caseId))
              .orderBy(desc(asks.createdAt))
              .limit(1);
            expect(c.state).toBe("waiting");
            expect(ask?.id).toBeDefined();
            expect(ask.id).not.toBe(before);
            return ask;
          }),
        { timeout: 40_000, interval: 100 },
      ),
    turns: () =>
      withWorkspace(workspaceId, (tx) =>
        tx.$count(caseEvents, eq(caseEvents.kind, "model_turn")),
      ),
  };
}
/** A connected store with one order. */
async function store() {
  const made = await shopify.ready();
  made.it.orders = [plain()];
  return made.admin;
}
const USED_UP = {
  rule: "no_allowance",
  question: "This month's AI is used up, so this one is yours.",
  proposalId: null,
};
/** Long enough for all tries of a step, which are a second apart. */
const quiet = () => new Promise((r) => setTimeout(r, 6_000));

test("a shop that pays: the crew works its ticket, and at the limit the next one goes to a person", async () => {
  const admin = await store();
  await onTeam(admin.workspaceId);
  model.replies = crew();
  const first = await (await ticket(admin)).asked();
  expect(first).toMatchObject({ rule: "real_shop" });
  expect(first.proposalId).not.toBeNull();
  expect(model.asked).toHaveLength(crew().length);
  // What the four turns cost, and not the most they could have.
  const spent = await booked(admin.workspaceId);
  expect(spent).toBeGreaterThan(0);
  expect(spent).toBeLessThan(15_000);

  await book(admin.workspaceId, limitsMicros.shop);
  const next = await (await ticket(admin)).asked();
  expect(next).toMatchObject({ ...USED_UP, found: [] });
  expect(model.asked).toHaveLength(crew().length);
});

test("a Sandbox shop's ticket goes to a person, with a store or without one", async () => {
  const admin = await store();
  expect(await (await ticket(admin)).asked()).toMatchObject({
    rule: "no_allowance",
    question: "This shop's plan has no AI, so this one is yours.",
  });
  const sample: Member = {
    workspaceId: await bareWorkspace(),
    userId: "u1",
    role: "admin",
  };
  expect(await (await ticket(sample)).asked()).toMatchObject({
    rule: "model_unavailable",
    question: "No model is connected here, so this one is yours.",
  });
  expect(model.asked).toEqual([]);
});

test("a limit in the middle of a case is met once, and only a person's no goes on", async () => {
  const admin = await store();
  await onTeam(admin.workspaceId);
  const [intake, ...rest] = crew();
  model.replies = [
    async () => {
      await book(admin.workspaceId, limitsMicros.shop);
      return intake;
    },
    ...rest,
  ];
  const t = await ticket(admin);
  const held = await t.asked();
  expect(held).toMatchObject(USED_UP);
  await quiet();
  expect((await t.asked()).id).toBe(held.id);
  expect(model.asked).toHaveLength(1);

  // As when a new month begins.
  await book(admin.workspaceId, 0);
  expect(await t.no(held.id)).toEqual({ ok: true });
  expect(await t.asked(held.id)).toMatchObject({ rule: "real_shop" });
  // Each turn was asked for, and paid, once.
  expect(model.asked).toHaveLength(crew().length);
  expect(await t.turns()).toBe(crew().length);
});

test.each([
  429, 529,
])("%i on every try: each is booked and given back, and a person has the case", async (status) => {
  const admin = await store();
  await onTeam(admin.workspaceId);
  const most: number[] = [];
  model.replies = Array.from({ length: 10 }, () => async () => {
    most.push(await booked(admin.workspaceId));
    return status;
  });
  const t = await ticket(admin);
  const ask = await t.asked();
  expect(ask).toMatchObject({
    rule: "broken",
    question: "I couldn't finish this one. What should happen?",
    found: [],
  });
  // The first try and the step's three more, and never two bookings at once.
  expect(most).toHaveLength(4);
  expect(most[0]).toBeGreaterThan(0);
  expect(new Set(most).size).toBe(1);
  expect(await booked(admin.workspaceId)).toBe(0);
  await quiet();
  expect(model.asked).toHaveLength(4);
});
