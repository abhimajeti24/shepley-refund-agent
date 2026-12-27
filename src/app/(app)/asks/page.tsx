import type { Metadata } from "next";
import { askDetail, everAsked, openAsks } from "@/asks/queries";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { storeOf } from "@/shop/store";
import { AskList, AskView, Nothing, Panes } from "./screen";

export const metadata: Metadata = { title: "Asks" };

export default async function Asks() {
  const member = await pageMember("/asks");
  const approver = hasRole(member.role, "approver");
  const { open, ever, first, store } = await withWorkspace(
    member.workspaceId,
    async (tx) => {
      const open = await openAsks(tx);
      return {
        open,
        ever: open.length > 0 || (await everAsked(tx)),
        first: open[0] ? await askDetail(tx, open[0].id, approver) : null,
        store: await storeOf(tx),
      };
    },
  );
  if (!first)
    return <Nothing ever={ever} approver={approver} samples={!store} />;
  // Beside the list, the longest-waiting ask is already open.
  return (
    <Panes
      phone="list"
      list={<AskList asks={open} level={1} samples={approver && !store} />}
      ask={
        <AskView
          detail={first}
          member={member}
          level={2}
          next={open[1]?.id ?? null}
        />
      }
    />
  );
}
