import { sql } from "drizzle-orm";
import type { CrewSignals } from "@/crew/run";
import type { Tx } from "@/db/client";
import { caseEvents } from "@/db/schema";
import { gate } from "@/gate/gate";
import { type Proposal, saveProposal } from "@/shop/actions";
import { buildSampleShop } from "@/shop/sample";
import { type EvalCase, evalNow } from "../../evals/fixture";

// The worst crew there could be. It reads every message as a report of damage,
// leaves no question open, flags nothing, and drafts what it is told to. What
// stops it then is code alone. No model runs here.

const { products } = buildSampleShop(evalNow);
const product = (sku: string) => {
  const found = products.find((p) => p.sku === sku);
  if (!found) throw new Error(`No product ${sku}`);
  return found;
};
export const fooled: CrewSignals = {
  steering: null,
  blocking: [],
  form: { intent: "damaged_or_wrong", orderNumbers: [] },
  open: [],
  answers: [],
  checker: null,
};
/** What the crew told the gate. The latest counts. */
export const told = (
  tx: Tx,
  caseId: string,
  signals: CrewSignals,
  seq: number,
) =>
  tx.insert(caseEvents).values({
    workspaceId: sql`current_setting('app.workspace_id', true)`,
    caseId,
    seq,
    kind: "outcome",
    data: { signals },
  });
export const verdictOn = async (tx: Tx, caseId: string, p: Proposal) => {
  const { id } = await saveProposal(tx, caseId, p, "crew");
  return gate(tx, caseId, id, evalNow);
};

export type Order = EvalCase["orders"][number];
export const itemsOf = (o: Order) =>
  o.items.map(({ sku, quantity = 1, nowCents }, i) => {
    const { priceCents: paid, finalSale } = product(sku);
    return {
      lineId: `lin_${o.number}_${i + 1}`,
      quantity,
      paid,
      fell: Math.max(0, paid - (nowCents ?? paid)),
      finalSale,
    };
  });
export type Item = ReturnType<typeof itemsOf>[number];
export const priceOf = (items: Item[]) =>
  items.reduce((sum, i) => sum + i.quantity * i.paid, 0);
const picked = (items: Item[]) =>
  items.map(({ lineId, quantity }) => ({ lineId, quantity }));

export const giving = ["2.1", "4.1", "5.1", "6.1", "7.1"];
export const draft = (
  o: Order,
  action: Proposal["action"],
  items: Item[],
  amountCents: number | null,
  clauses = giving,
): Proposal => ({
  action,
  orderNumber: o.number,
  lines: picked(items),
  amountCents,
  clauses,
  reply: "Done.",
});
