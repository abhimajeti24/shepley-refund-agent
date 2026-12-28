import type { Metadata } from "next";
import { onFreshOrder } from "@/asks/fresh";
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
  const { workspaceId } = member;
  const { open, ever, detail, store, stale } = await onFreshOrder(
    workspaceId,
    () =>
      withWorkspace(workspaceId, async (tx) => {
        const open = await openAsks(tx);
        return {
          open,
          ever: open.length > 0 || (await everAsked(tx)),
          detail: open[0] ? await askDetail(tx, open[0].id, approver) : null,
          store: await storeOf(tx),
        };
      }),
  );
  if (!detail)
    return <Nothing ever={ever} approver={approver} samples={!store} />;
  // Beside the list, the longest-waiting ask is already open.
  return (
    <Panes
      phone="list"
      list={<AskList asks={open} level={1} samples={approver && !store} />}
      ask={
        <AskView
          detail={detail}
          member={member}
          level={2}
          next={open[1]?.id ?? null}
          stale={stale}
        />
      }
    />
  );
}
