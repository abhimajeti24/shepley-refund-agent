"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import type { z } from "zod";
import { typedKey } from "@/api/arrival";
import { apiErrors, ticketLimits } from "@/api/facts";
import { openTicket, TicketForm, TicketKey } from "@/api/tickets";
import { type Member, requireMember } from "@/auth/guard";
import { turnAway } from "@/auth/page";
import { withWorkspace } from "@/db/client";
import { logError } from "@/lib/log";
import { storeOf } from "@/shop/store";

type Field = keyof z.infer<typeof TicketForm>;
export type Problems = Partial<Record<Field, string>>;
/**
 * "failed": nothing may be stored, or a case whose run did not start. The same
 * form can be sent again. For about a minute it can fail again, and then it
 * leads to that one case.
 */
export type Sent =
  | { caseId: string }
  | { problems: Problems }
  | { problem: string }
  | "failed";

const upTo = (most: number) =>
  `Use up to ${most.toLocaleString("en-US")} characters.`;
const HIDDEN = "This has a character that can't be stored. Type it again.";
const no: Record<
  Extract<Awaited<ReturnType<typeof openTicket>>, string>,
  string
> = {
  not_ready: apiErrors.not_ready.message,
  key_reused:
    "This form has opened a case already. Look for it on Cases before you open another.",
  shop_full: apiErrors.shop_full.message,
};

/** "Mara Lind <mara@example.com>", as a mail program copies it, is her address. */
const addressIn = (text: string) =>
  text.trim().match(/^[^<>]*<([^<>]+)>$/)?.[1] ?? text;

/** The ticket in the form, or what is wrong with each field. */
function read(form: FormData) {
  const typed = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  // A browser sends the ends of lines as Windows writes them.
  const message = typed("message").replace(/\r\n?/g, "\n");
  const ticket = TicketForm.safeParse({
    from: addressIn(typed("from")),
    subject: typed("subject").trim() || "No subject",
    message,
  });
  const problems: Problems = {};
  for (const { path, code } of ticket.error?.issues ?? []) {
    const name = path[0] as Field;
    problems[name] ??=
      name === "from"
        ? "Use an email address, like mara@example.com."
        : code === "custom"
          ? HIDDEN
          : upTo(ticketLimits[name]);
  }
  if (!message.trim()) problems.message = "Paste what the customer wrote.";
  return { ticket: ticket.data, problems };
}

/**
 * Opens a case for a message that staff type in. The session decides who they
 * are and which store it is for. The form says for which it was opened, which is
 * only compared.
 */
export async function newTicketAction(form: FormData): Promise<Sent> {
  let member: Member;
  try {
    member = await requireMember(await headers(), "approver");
  } catch (e) {
    turnAway(e);
    return { problem: "Only approvers can take a ticket." };
  }
  const { workspaceId, guest = false } = member;
  if (form.get("workspace") !== workspaceId)
    return {
      problem:
        "You are signed in to another workspace now, so no ticket was taken.",
    };
  const key = TicketKey.safeParse(form.get("key"));
  if (!key.success)
    return {
      problem: "That could not be read. Reload the page and try again.",
    };
  const { ticket, problems } = read(form);
  if (!ticket || Object.keys(problems).length) return { problems };
  try {
    if (!(await withWorkspace(workspaceId, storeOf)))
      return {
        problem: "Only the workspace of a store takes typed tickets.",
      };
    const shop = { workspaceId, guest };
    const opened = await openTicket(shop, ticket, typedKey(key.data));
    if (typeof opened === "string") return { problem: no[opened] };
    if ("refused" in opened) return { problem: opened.message };
    // The browser keeps the list of cases as it was, for its back button.
    refresh();
    return { caseId: opened.caseId };
  } catch (e) {
    logError("new ticket", e);
    return "failed";
  }
}
