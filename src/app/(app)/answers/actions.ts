"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { type Member, requireMember } from "@/auth/guard";
import { nameOf } from "@/auth/names";
import { turnAway } from "@/auth/page";
import { type Tx, withWorkspace } from "@/db/client";
import { comesNext } from "@/flows/start";
import { actionsInWords, day, whenInWords } from "@/lib/format";
import { logError } from "@/lib/log";
import type { Answer } from "@/memory/answers";
import {
  AnswerDraft,
  confirmAnswer,
  type From,
  markWrong,
  preview,
  type Refused,
  retireAnswer,
  type SaveResult,
  Seen,
  Settled,
  type Source,
  saveAnswer,
} from "@/memory/save";

/** Another saved answer, as the screens show it. */
export type Other = { id: string; ruling: string; covers: string; by: string };
type Saved = Extract<SaveResult, { ok: true }>;
export type Changed =
  | Saved
  | {
      ok: false;
      problem: string;
      /** The answers in the way, when that is the problem. Empty: none is now. */
      others?: Other[];
      /** One of them counts for new cases, and the one to save does not. */
      endsForNew?: boolean;
      /** The version in use now, when this one was edited. */
      newest?: string;
    };
export type Preview = {
  of: number;
  matches: { caseId: string; subject: string }[];
  overlaps: Other[];
  endsForNew?: boolean;
};

const Id = z.string().regex(/^[\w-]{1,80}$/);
const About = z.union([
  z.strictObject({ askId: Id }),
  z.strictObject({ answerId: Id }),
]);
const Origin = z.union([
  z.strictObject({ askId: Id }),
  z.strictObject({ answerId: Id, seen: Seen }),
]);
const failed = (problem: string): Changed => ({ ok: false, problem });
const unread = failed("That could not be read. Reload the page and try again.");

/** The person asking, or null when they may not change answers. */
async function approver(): Promise<Member | null> {
  try {
    return await requireMember(await headers(), "approver");
  } catch (e) {
    turnAway(e);
    return null;
  }
}

const shown = (found: Answer[], member: Member): Promise<Other[]> =>
  Promise.all(
    found.map(async (a) => ({
      id: a.id,
      ruling: a.ruling,
      covers: `${actionsInWords(a.actions)} · ${whenInWords(a.when)}`,
      by: `${await nameOf(a.decidedBy, member)}, ${day(a.createdAt)}`,
    })),
  );

/** One change to an answer, in a transaction of its own, and what came of it. */
async function change(
  what: string,
  run: (
    tx: Tx,
    member: Member,
  ) => Promise<SaveResult | "forbidden" | "not_found">,
  /** What else to say of it, once it is kept. */
  more?: (made: Saved, member: Member) => Promise<Saved>,
): Promise<Changed> {
  const member = await approver();
  if (!member) return failed("Only approvers can change answers.");
  try {
    const result = await withWorkspace(member.workspaceId, (tx) =>
      run(tx, member),
    );
    if (result === "forbidden")
      return failed("Only approvers can change answers.");
    if (result === "not_found") return failed("This is not here any more.");
    if (result.ok) {
      refresh();
      return more ? await more(result, member) : result;
    }
    if (result.why === "refused") {
      if (result.changed) refresh();
      return { ok: false, problem: result.problem, newest: result.newest };
    }
    return {
      ok: false,
      problem: "Another answer covers some of the same cases.",
      others: await shown(result.with, member),
      endsForNew: result.endsForNew,
    };
  } catch (e) {
    logError(what, e);
    return failed("Something went wrong. Try again.");
  }
}

/** What the conditions would have covered. Null when that cannot be said. */
export async function previewAction(
  from: Source,
  draft: unknown,
): Promise<Preview | null> {
  const member = await approver();
  const source = About.safeParse(from);
  // Only the conditions count, so it need not wait for the words.
  const conditions = AnswerDraft.pick({ when: true }).safeParse(draft);
  if (!member || !source.success || !conditions.success) return null;
  const { when } = conditions.data;
  try {
    const found = await withWorkspace(member.workspaceId, (tx) =>
      preview(tx, source.data, { question: "", ruling: "", actions: [], when }),
    );
    return { ...found, overlaps: await shown(found.overlaps, member) };
  } catch (e) {
    logError("preview", e);
    return null;
  }
}

/**
 * Saves an answer from an approved ask, or an edit of a saved one. A first save
 * also says whether the next sample case should close on it.
 */
export async function saveAnswerAction(
  from: From,
  draft: unknown,
  settled?: unknown,
): Promise<Changed> {
  const source = Origin.safeParse(from);
  const read = AnswerDraft.safeParse(draft);
  const said = Settled.optional().safeParse(settled);
  if (!source.success || !read.success || !said.success) return unread;
  return change(
    "save answer",
    (tx, member) =>
      saveAnswer(tx, member, source.data, read.data, new Date(), said.data),
    "askId" in source.data ? withNext : undefined,
  );
}

/** Looked up once the answer has committed, which stands whatever this finds. */
async function withNext(made: Saved, member: Member): Promise<Saved> {
  try {
    const { closedBy } = await withWorkspace(member.workspaceId, (tx) =>
      comesNext(tx, member),
    );
    return { ...made, closesNext: closedBy.includes(made.id) };
  } catch (e) {
    logError("next sample", e);
    return made;
  }
}

/** Keeps an answer that needed review, if it still is as the person saw it. */
export async function confirmAction(id: string, seen: Seen): Promise<Changed> {
  const answer = Id.safeParse(id);
  const saw = Seen.safeParse(seen);
  if (!answer.success || !saw.success) return unread;
  const result = await change("confirm answer", (tx, member) =>
    confirmAnswer(tx, member, answer.data, saw.data, new Date()),
  );
  // Refused when it changed meanwhile: show what it is now.
  if (!result.ok) refresh();
  return result;
}

/** What stopping or marking an answer came to. */
const did = (
  id: string,
  done: "ok" | "forbidden" | "not_found" | Refused,
): SaveResult | "forbidden" | "not_found" =>
  done === "ok" ? { ok: true, id } : done;

export async function retireAction(id: string): Promise<Changed> {
  const answer = Id.safeParse(id);
  if (!answer.success) return unread;
  const result = await change("retire answer", async (tx, member) =>
    did(answer.data, await retireAnswer(tx, member, answer.data, new Date())),
  );
  // Already retired: show the answers as they are now.
  if (!result.ok) refresh();
  return result;
}

/** A person says an answer was wrong on a case it was used on. */
export async function wrongAction(
  id: string,
  caseId: string,
): Promise<Changed> {
  const answer = Id.safeParse(id);
  const on = Id.safeParse(caseId);
  if (!answer.success || !on.success) return unread;
  return change("mark wrong", async (tx, member) =>
    did(
      answer.data,
      await markWrong(tx, member, answer.data, on.data, new Date()),
    ),
  );
}
