import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { askDetail, openAsks } from "@/asks/queries";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { AskList, AskView, Panes } from "../screen";

export const metadata: Metadata = { title: "Ask" };

export default async function Ask({ params }: PageProps<"/asks/[id]">) {
  const { id } = await params;
  const member = await pageMember(`/asks/${id}`);
  const { open, detail } = await withWorkspace(
    member.workspaceId,
    async (tx) => ({
      open: await openAsks(tx),
      detail: await askDetail(tx, id),
    }),
  );
  if (!detail) notFound();
  const at = open.findIndex((a) => a.id === id);
  const next = open[at + 1]?.id ?? open.find((a) => a.id !== id)?.id ?? null;
  const approver = hasRole(member.role, "approver");

  return (
    <>
      <Link
        href="/asks"
        className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline md:hidden"
      >
        All asks
      </Link>
      <Panes
        phone="ask"
        list={
          open.length > 0 && (
            <AskList asks={open} current={id} level={2} approver={approver} />
          )
        }
        ask={<AskView detail={detail} member={member} level={1} next={next} />}
      />
    </>
  );
}
