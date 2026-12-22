"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { AuthError, type Member, requireMember } from "@/auth/guard";
import { type Tx, withWorkspace } from "@/db/client";
import { actionsInWords, day, whenInWords } from "@/lib/format";
import { logError } from "@/lib/log";
import type { Answer } from "@/memory/answers";
import { answerDetail } from "@/memory/queries";
import {
  AnswerDraft,
  confirmAnswer,
  type From,
  markWrong,
  preview,
  retireAnswer,
  type SaveResult,
  Seen,
  Settled,
  saveAnswer,
} from "@/memory/save";
import { nameOf } from "../asks/screen";

/** Another saved answer, as the screens show it. */
export type Other = { id: string; ruling: string; covers: string; by: string };
export type Changed =
  | { ok: true; id: string }
  /** With the answers in the way, when that is the problem. */
  | { ok: false; problem: string; others?: Other[] };
export type Preview = {
  of: number;
  matches: { caseId: string; subject: string }[];
  overlaps: Other[];
};

const Id = z.string().regex(/^[\w-]{1,80}$/);
const Source = z.union([
  z.strictObject({ askId: Id }),
  z.strictObject({ answerId: Id }),
]);
const failed = (problem: string): Changed => ({ ok: false, problem });
const unread = failed("That could not be read. Reload the page and try again.");

/** The person asking, or null when they may not change answers. */
async function approver(): Promise<Member | null> {
  try {
    return await requireMember(await headers(), "approver");
  } catch (e) {
    if (e instanceof AuthError) return null;
    throw e;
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
      return result;
    }
    if (result.why === "refused") return failed(result.problem);
    return {
      ok: false,
      problem: "Another answer covers some of the same cases.",
      others: await shown(result.with, member),
    };
  } catch (e) {
    logError(what, e);
    return failed("Something went wrong. Try again.");
  }
}

/** What the conditions would have covered. Null when that cannot be said. */
export async function previewAction(
  from: From,
  draft: unknown,
): Promise<Preview | null> {
  const member = await approver();
  const source = Source.safeParse(from);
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

/** Saves an answer from an approved ask, or an edit of a saved one. */
export async function saveAnswerAction(
  from: From,
  draft: unknown,
  settled?: unknown,
): Promise<Changed> {
  const source = Source.safeParse(from);
  const read = AnswerDraft.safeParse(draft);
  const said = Settled.optional().safeParse(settled);
  if (!source.success || !read.success || !said.success) return unread;
  return change("save answer", (tx, member) =>
    saveAnswer(tx, member, source.data, read.data, new Date(), said.data),
  );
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

export async function retireAction(id: string): Promise<Changed> {
  const answer = Id.safeParse(id);
  if (!answer.success) return unread;
  return change("retire answer", async (tx, member) => {
    const done = await retireAnswer(tx, member, answer.data, new Date());
    return done === "ok" ? { ok: true, id: answer.data } : done;
  });
}

/** A person says an answer was wrong on a case it was used on. */
export async function wrongAction(
  id: string,
  caseId: string,
): Promise<Changed> {
  const answer = Id.safeParse(id);
  const on = Id.safeParse(caseId);
  if (!answer.success || !on.success) return unread;
  return change("mark wrong", async (tx, member) => {
    const now = new Date();
    // Marking an old version would leave the one made from it in use.
    const found = await answerDetail(tx, answer.data, now);
    if (found?.standing === "retired")
      return {
        ok: false,
        why: "refused",
        problem:
          "This answer was edited or stopped since you opened this page. Reload to see it as it is now.",
      };
    const done = await markWrong(tx, member, answer.data, on.data, now);
    return done === "ok" ? { ok: true, id: answer.data } : done;
  });
}
