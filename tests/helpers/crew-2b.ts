import { eq } from "drizzle-orm";
import { addEvent, type EventKind } from "@/agent/cases";
import { type CrewTurn, parse } from "@/crew/call";
import { withWorkspace } from "@/db/client";
import { cases, shopOrders } from "@/db/schema";
import { fill, samples } from "@/flows/samples";
import { Proposal, saveProposal } from "@/shop/actions";
import { placeOrder } from "@/shop/scenario";
import events from "../fixtures/crew-2b-events.json";
import { shop } from "./shop";

type Event = { seq: number; kind: EventKind; data: unknown };

/**
 * A shop whose case1 was worked to a saved draft by crew-0579281e, or left
 * before its outcome with none. The events are the ones that crew wrote when it
 * played its `asks` recording, now the `flagged` sample, less those `keep` leaves out.
 */
export async function workedBy2b(keep = (_seq: number) => true): Promise<{
  ws: string;
  proposalId: string | null;
}> {
  const ws = await shop();
  const now = new Date();
  const kept = events.filter((e) => keep(e.seq));
  const proposalId = await withWorkspace(ws, async (tx) => {
    const placed = await placeOrder(tx, samples.flagged.scene, now.getTime());
    const [order] = await tx
      .select({ customerId: shopOrders.customerId })
      .from(shopOrders)
      .where(eq(shopOrders.number, placed.orderNumber));
    await tx
      .update(cases)
      .set({
        customerId: order.customerId,
        agentVersion: "crew-0579281e",
        // Nothing more to play: it must not call a model.
        replay: { turns: [] },
      })
      .where(eq(cases.id, "case1"));
    const filled = (all: unknown[], id = "") =>
      fill<Event[]>(all, {
        ...placed,
        today: now.toISOString().slice(0, 10),
        proposalId: id,
      });
    const drafted = filled(events)
      .map((e) => e.data as CrewTurn)
      .find((turn) => turn.role === "resolver");
    const draft = drafted && parse(drafted.content, Proposal);
    if (!draft) throw new Error("The fixture holds no draft");
    const id =
      kept.at(-1)?.kind === "outcome"
        ? (await saveProposal(tx, "case1", draft.value, "crew")).id
        : null;
    for (const e of filled(kept, id ?? "")) await addEvent(tx, "case1", e);
    return id;
  });
  return { ws, proposalId };
}
