import { and, eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { story } from "@/app/(app)/cases/[id]/story";
import { askDetail } from "@/asks/queries";
import { askWords } from "@/asks/words";
import type { Member } from "@/auth/guard";
import { crewModels, type Role } from "@/crew/models";
import { withWorkspace } from "@/db/client";
import { asks, caseEvents, cases } from "@/db/schema";
import { type SampleName, samples } from "@/flows/samples";
import { answerAsk, startSampleCase } from "@/flows/start";
import { actionsInWords, whenInWords } from "@/lib/format";
import { offerFor, saveAnswer } from "@/memory/save";
import type { Demo, Told, ToldRow } from "@/site/demo";
import { bareWorkspace } from "../helpers/db";

/** The day the front page's cases happen on, so its file never changes. */
const NOW = new Date("2026-12-23T12:00:00Z");

// An order line and its SKU get a new name every time, so a finding that names
// one is left out: the recorded words are shown whole or not at all.
const passing = /\blin_|TF-SAMPLE-/;

type Entry = NonNullable<Awaited<ReturnType<typeof story>>>["entries"][number];
const toldRows = (entries: Entry[]): ToldRow[] =>
  entries.map(({ text, quote, details, used }) => ({
    text,
    ...(quote ? { quote } : {}),
    ...(details?.length
      ? { details: details.filter((d) => !passing.test(d)) }
      : {}),
    ...(used ? { used: true as const } : {}),
  }));

/** One case as the app tells it. */
async function told(member: Member, caseId: string, askId?: string) {
  return withWorkspace(member.workspaceId, async (tx): Promise<Told> => {
    const c = await story(tx, caseId, member);
    const [stored] = await tx
      .select({ message: cases.message, reply: cases.reply })
      .from(cases)
      .where(eq(cases.id, caseId));
    const d = askId ? await askDetail(tx, askId) : null;
    if (!c?.customer || (askId && !d?.proposal)) throw new Error("not told");
    // Each case has one such line, so a new recording cannot lose another
    // without this failing.
    const leftOut = c.entries
      .flatMap((e) => e.details ?? [])
      .filter((d) => passing.test(d));
    expect(leftOut, c.subject).toHaveLength(1);
    return {
      customer: c.customer,
      subject: c.subject,
      message: stored.message,
      rows: toldRows(c.entries),
      ask: d?.proposal
        ? {
            question: d.ask.question,
            ...askWords(d),
            reply: d.proposal.reply,
          }
        : null,
      reply: stored.reply,
      costMicros: c.total,
    };
  });
}

/** Waits until the case's run has got this far. */
const reaches = (
  member: Member,
  caseId: string,
  ...states: (typeof cases.$inferSelect)["state"][]
) =>
  vi.waitFor(
    async () => {
      const [c] = await withWorkspace(member.workspaceId, (tx) =>
        tx
          .select({ state: cases.state })
          .from(cases)
          .where(eq(cases.id, caseId)),
      );
      expect(states).toContain(c.state);
      return c.state;
    },
    { timeout: 40_000, interval: 200 },
  );

/** Starts a sample and waits until it closes or asks. */
async function run(member: Member, which: SampleName) {
  const made = await startSampleCase(member, which, NOW);
  if (made === "full") throw new Error("the shop is full");
  const { caseId } = made;
  const state = await reaches(member, caseId, "waiting", "closed");
  const [ask] =
    state === "waiting"
      ? await withWorkspace(member.workspaceId, (tx) =>
          tx.select().from(asks).where(eq(asks.caseId, caseId)),
        )
      : [];
  return { caseId, askId: ask?.id };
}

/** Maya's case up to her question, in a shop of its own. */
async function maya() {
  const member: Member = {
    userId: "u1",
    workspaceId: await bareWorkspace(),
    role: "approver",
  };
  const { caseId, askId } = await run(member, "asks");
  if (!askId) throw new Error("Maya's case closed without asking");
  return { member, caseId, askId, first: await told(member, caseId, askId) };
}

/** Approves what was drafted, and lets the five seconds for undo pass. */
async function approve({
  member,
  caseId,
  askId,
}: Awaited<ReturnType<typeof maya>>) {
  const d = await withWorkspace(member.workspaceId, (tx) =>
    askDetail(tx, askId),
  );
  await answerAsk(member, askId, {
    choice: "approve",
    proposalHash: d?.proposal?.hash ?? "",
  });
  await reaches(member, caseId, "closed");
}

async function tom(member: Member) {
  const { caseId, askId } = await run(member, "again");
  return told(member, caseId, askId);
}

/** What each role's model turns cost on one case. */
async function byRole(member: Member, caseId: string) {
  const turns = await withWorkspace(member.workspaceId, (tx) =>
    tx
      .select({ data: caseEvents.data, costMicros: caseEvents.costMicros })
      .from(caseEvents)
      .where(
        and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "model_turn")),
      ),
  );
  const total = Object.fromEntries(
    Object.keys(crewModels).map((role) => [role, 0]),
  ) as Record<Role, number>;
  for (const t of turns) total[(t.data as { role: Role }).role] += t.costMicros;
  return total;
}

async function savedPath() {
  const m = await maya();
  await approve(m);
  const offer = await withWorkspace(m.member.workspaceId, async (tx) => {
    const offer = await offerFor(tx, m.askId);
    if (!offer) throw new Error("no answer offered");
    const saved = await saveAnswer(
      tx,
      m.member,
      { askId: m.askId },
      offer.draft,
      new Date(),
    );
    expect(saved).toMatchObject({ ok: true });
    return offer;
  });
  return {
    first: m.first,
    whole: await told(m.member, m.caseId),
    roleMicros: await byRole(m.member, m.caseId),
    offer: {
      question: offer.draft.question,
      ruling: offer.draft.ruling,
      does: actionsInWords(offer.draft.actions),
      when: whenInWords(offer.draft.when),
    },
    tom: await tom(m.member),
  };
}

async function approvedPath() {
  const m = await maya();
  await approve(m);
  return tom(m.member);
}

async function declinedPath() {
  const m = await maya();
  const { afterNo } = samples.asks.recording;
  if (!afterNo) throw new Error("no recording of a no");
  await answerAsk(m.member, m.askId, {
    choice: "decline",
    reason: afterNo.reason,
  });
  await reaches(m.member, m.caseId, "closed");
  return { whole: await told(m.member, m.caseId), tom: await tom(m.member) };
}

/** What a case's story gained after the point it was first told at. */
function added(first: Told, whole: Told) {
  expect(whole.rows.slice(0, first.rows.length)).toEqual(first.rows);
  if (whole.reply === null) throw new Error("it sent no reply");
  return { rows: whole.rows.slice(first.rows.length), reply: whole.reply };
}

describe("the front page's cases", () => {
  test(
    "are what the crew, the gate and the executor do",
    { timeout: 120_000 },
    async () => {
      const [saved, approved, declined] = await Promise.all([
        savedPath(),
        approvedPath(),
        declinedPath(),
      ]);
      const { recording } = samples.asks;
      const { afterNo } = recording;
      if (!recording.recordedOn || !afterNo) throw new Error("not recorded");
      // A no, or a yes nobody saved, leaves the next case the same.
      expect(declined.tom).toEqual(approved);

      const demo: Demo = {
        crewVersion: recording.crewVersion,
        recordedOn: recording.recordedOn,
        first: saved.first,
        approved: added(saved.first, saved.whole),
        offer: saved.offer,
        declined: {
          recordedOn: afterNo.recordedOn,
          reason: afterNo.reason,
          ...added(saved.first, declined.whole),
        },
        next: { saved: saved.tom, unsaved: approved },
        roleMicros: saved.roleMicros,
      };

      expect(demo.first.ask?.question).toBe("Refund $95.00 on order 10482?");
      expect(demo.next.saved.ask).toBeNull();
      expect(demo.next.saved.rows.filter((r) => r.used)).toEqual([
        expect.objectContaining({ quote: demo.offer.ruling }),
      ]);
      expect(demo.next.unsaved.ask).not.toBeNull();
      expect(demo.declined.reply).not.toBe(demo.approved.reply);
      // How each path ends.
      expect(
        [demo.approved, demo.declined, demo.next.saved].map(
          (path) => path.rows.at(-1)?.text,
        ),
      ).toEqual([
        "Refunded $95.00",
        "Replied without changing anything",
        "Refunded $54.00",
      ]);
      expect(Object.values(demo.roleMicros).reduce((a, b) => a + b)).toBe(
        demo.first.costMicros,
      );

      const file = `${JSON.stringify(demo, null, 2)}\n`;
      expect(file).not.toMatch(
        /\{\{|@example\.com|\b(lin|ans|case)_|TF-SAMPLE-/,
      );
      expect(Buffer.byteLength(file)).toBeLessThan(12 * 1024);
      await expect(file).toMatchFileSnapshot("../../src/site/demo.json");
    },
  );
});
