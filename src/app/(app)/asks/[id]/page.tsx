import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { onFreshOrder } from "@/asks/fresh";
import { askDetail, openAsks } from "@/asks/queries";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { afterApproval } from "@/memory/save";
import { storeOf } from "@/shop/store";
import { AskList, AskView, Panes } from "../screen";

export const metadata: Metadata = { title: "Ask" };

export default async function Ask({ params }: PageProps<"/asks/[id]">) {
  const { id } = await params;
  const member = await pageMember(`/asks/${id}`);
  const approver = hasRole(member.role, "approver");
  const { workspaceId } = member;
  const { open, detail, after, store, stale } = await onFreshOrder(
    workspaceId,
    () =>
      withWorkspace(workspaceId, async (tx) => {
        const detail = await askDetail(tx, id, approver);
        return {
          open: await openAsks(tx),
          detail,
          after:
            approver && detail?.decision ? await afterApproval(tx, id) : null,
          store: await storeOf(tx),
        };
      }),
  );
  if (!detail) notFound();
  // What was asked is deleted. What came of it is on the page of the case.
  if (detail.blankedAt) redirect(`/cases/${detail.ask.caseId}`);
  const at = open.findIndex((a) => a.id === id);
  const next = open[at + 1]?.id ?? open.find((a) => a.id !== id)?.id ?? null;

  return (
    <>
      <Link
        href="/asks"
        prefetch={false}
        className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline md:hidden"
      >
        All asks
      </Link>
      <Panes
        phone="ask"
        list={
          <AskList
            asks={open}
            current={id}
            level={2}
            samples={approver && !store}
          />
        }
        ask={
          <AskView
            detail={detail}
            member={member}
            level={1}
            next={next}
            after={after}
            stale={stale}
          />
        }
      />
    </>
  );
}
