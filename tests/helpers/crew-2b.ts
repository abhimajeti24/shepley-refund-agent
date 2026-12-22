import { eq } from "drizzle-orm";
import { addEvent, type EventKind } from "@/agent/cases";
import { type CrewTurn, parse } from "@/crew/call";
import { withWorkspace } from "@/db/client";
import { cases, shopOrders } from "@/db/schema";
import { fromTemplate, samples } from "@/flows/samples";
import { Proposal, saveProposal } from "@/shop/actions";
import { placeOrder } from "@/shop/scenario";
import events from "../fixtures/crew-2b-events.json";
import { shop } from "./shop";

type Event = { seq: number; kind: EventKind; data: unknown };

/**
 * A shop whose case1 was worked to a saved draft by crew-0579281e, or stopped
 * after event `last` with none. The events are the ones that crew wrote when it
 * played the 2b `asks` recording.
 */
export async function workedBy2b(last = events.length): Promise<{
  ws: string;
  proposalId: string | null;
}> {
  const ws = await shop();
  const now = new Date();
  const proposalId = await withWorkspace(ws, async (tx) => {
    const placed = await placeOrder(tx, samples.asks.scene, now.getTime());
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
      fromTemplate(
        { crewVersion: "crew-0579281e", recordedOn: null, turns: all },
        { ...placed, ...{ proposalId: id } },
        now,
      ) as unknown as Event[];
    const drafted = filled(events)
      .map((e) => e.data as CrewTurn)
      .find((turn) => turn.role === "resolver");
    const draft = drafted && parse(drafted.content, Proposal);
    if (!draft) throw new Error("The fixture holds no draft");
    const id =
      last < events.length
        ? null
        : (await saveProposal(tx, "case1", draft.value, "crew")).id;
    for (const e of filled(events.slice(0, last), id ?? ""))
      await addEvent(tx, "case1", e);
    return id;
  });
  return { ws, proposalId };
}
