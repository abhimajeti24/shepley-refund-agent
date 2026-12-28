import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { firstSteps } from "@/shop/ready";
import { storeOf } from "@/shop/store";
import { note } from "../../(settings)/setting";
import { sheet } from "../../asks/screen";
import { allDone, FirstSteps } from "../../shop/first-steps";
import { NewTicket } from "./new-ticket";

export const metadata: Metadata = { title: "New ticket" };

/** Where staff of a store type in what a customer wrote to them. */
export default async function NewTicketPage() {
  const member = await pageMember("/cases/new");
  const { store, steps } = await withWorkspace(
    member.workspaceId,
    async (tx) => {
      const store = await storeOf(tx);
      return { store, steps: await firstSteps(tx, store) };
    },
  );
  if (!store) notFound();
  return (
    <div className="max-w-2xl">
      <Link
        href="/cases"
        prefetch={false}
        className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
      >
        All cases
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">New ticket</h1>
      {!hasRole(member.role, "approver") ? (
        <p className={`mt-6 py-3 ${note}`}>Only approvers can take a ticket.</p>
      ) : allDone(steps) ? (
        <div className={`mt-6 px-4 py-5 sm:px-6 ${sheet}`}>
          <NewTicket
            // What was typed for one store is not carried into another.
            key={member.workspaceId}
            workspace={member.workspaceId}
            idempotencyKey={randomUUID()}
          />
        </div>
      ) : (
        <FirstSteps of={steps} admin={hasRole(member.role, "admin")} />
      )}
    </div>
  );
}
