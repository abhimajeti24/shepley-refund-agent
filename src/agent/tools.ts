import type Anthropic from "@anthropic-ai/sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db/client";
import {
  cases,
  shopActions,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import {
  checkProposal,
  countedOnce,
  Proposal,
  saveProposal,
  settledLines,
} from "@/shop/actions";
import { shopName } from "@/shop/clause";
import { getOrder, parseOrderNumber } from "@/shop/queries";
import { storeOf } from "@/shop/store";

export const Ask = z.object({
  reason: z.enum([
    "over_limit",
    "policy_silent",
    "policy_conflict",
    "late_parcel",
    "person_decides",
    "missing_fact",
    "suspicious_message",
    "more_than_one_action",
  ]),
  question: z
    .string()
    .describe("One question the person can answer without opening the order."),
  found: z.array(z.string()).describe("The facts that matter, one per entry."),
  wouldDo: z.string().describe("What you would do if it were up to you."),
});
export type Ask = z.infer<typeof Ask>;

const inputs = {
  list_orders: z.object({}),
  get_order: z.object({ orderNumber: z.int() }),
  propose: Proposal,
  ask_person: Ask,
};

// Zod adds these, and the API refuses them in a strict schema. The full Zod
// schema still checks every input in runTool.
const NOT_STRICT = ["$schema", "minimum", "maximum"];
export const strict = (schema: z.ZodType): Anthropic.Tool.InputSchema =>
  JSON.parse(
    JSON.stringify(z.toJSONSchema(schema), (key, value) =>
      NOT_STRICT.includes(key) ? undefined : value,
    ),
  );

const descriptions: Record<keyof typeof inputs, string> = {
  list_orders:
    "The sender's 20 newest orders, newest first, with what was in each. Only orders placed from the sender's address are ever visible.",
  get_order:
    "One of the sender's orders in full: its lines, dates and parcel, and what was already done for it. All amounts are in cents. The daysSince numbers are already counted for you, and daysSinceDue is negative while a parcel is not due yet. alreadySettled is how many of that line were refunded or replaced before. Someone else's order number gives the same answer as a number that does not exist.",
  propose:
    "Finish the ticket with one action and a reply to the customer. It is carried out at once. If the shop's system refuses it, you are told why and can try again.",
  ask_person:
    "Finish the ticket by handing it to a person at the shop. They see your question, what you found and what you would do.",
};

export const tools: Anthropic.Tool[] = Object.entries(inputs).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof inputs],
    input_schema: strict(schema),
    strict: true,
  }),
);

const DAY = 86_400_000;
/** Whole UTC days, the way a person counts on a calendar. */
const daysBetween = (from: Date, to: Date) =>
  Math.floor(+to / DAY) - Math.floor(+from / DAY);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * An order can stop fitting while the crew works, when another ticket of its
 * customer copies it. This breaks the step, and the next try of it puts the case
 * to a person before any model hears of the order. In a sample shop all fit.
 */
function mustFit({ misfit }: { misfit: unknown }) {
  if (misfit) throw new Error("An order of this customer does not fit");
}

async function listOrders(tx: Tx, customerId: string, now: Date) {
  const orders = await tx
    .select()
    .from(shopOrders)
    .where(
      and(eq(shopOrders.customerId, customerId), eq(shopOrders.hidden, false)),
    )
    .orderBy(desc(shopOrders.number))
    .limit(20);
  for (const order of orders) mustFit(order);
  const lines = await tx
    .select({
      orderId: shopOrderLines.orderId,
      quantity: shopOrderLines.quantity,
      name: shopProducts.name,
    })
    .from(shopOrderLines)
    .innerJoin(shopProducts, eq(shopProducts.id, shopOrderLines.productId))
    .where(
      inArray(
        shopOrderLines.orderId,
        orders.map((o) => o.id),
      ),
    )
    .orderBy(asc(shopOrderLines.id));
  return orders.map((o) => ({
    orderNumber: o.number,
    status: o.status,
    orderedOn: isoDay(o.orderedAt),
    daysSinceOrdered: daysBetween(o.orderedAt, now),
    totalCents: o.totalCents,
    refundedCents: o.refundedCents,
    items: lines
      .filter((l) => l.orderId === o.id)
      .map((l) => `${l.quantity} x ${l.name}`),
  }));
}

/**
 * What was already done for an order. `afterMessage` and the items are only there
 * in a store, so the bytes that a sample shop was recorded with stay.
 */
export type EarlierAction = {
  kind: (typeof shopActions.$inferSelect)["kind"];
  amountCents: number | null;
  daysAgo: number;
  /** It was done after the customer wrote. */
  afterMessage?: true;
  /** What was sent again then, as in "1 x Wool hat", for a sentence of ours. */
  items?: string[];
};

async function orderInFull(
  tx: Tx,
  customerId: string,
  number: number,
  now: Date,
  wroteAt: Date,
) {
  // The lock on the customer. Everything below reads only the order found here.
  const [own] = await tx
    .select({ id: shopOrders.id })
    .from(shopOrders)
    .where(
      and(
        eq(shopOrders.number, number),
        eq(shopOrders.customerId, customerId),
        eq(shopOrders.hidden, false),
      ),
    );
  const order = own && (await getOrder(tx, number));
  if (!order) return null;
  mustFit(order);
  const settled = await settledLines(tx, own.id);
  const earlier = await tx
    .select({
      kind: shopActions.kind,
      amountCents: shopActions.amountCents,
      lines: shopActions.lines,
      createdAt: shopActions.createdAt,
    })
    .from(shopActions)
    .where(and(eq(shopActions.orderId, own.id), countedOnce))
    .orderBy(asc(shopActions.createdAt));
  // A refund carries Shopify's own time, whenever it was copied.
  const inStore = (await storeOf(tx)) !== null;
  const nameOf = (id: string) => order.lines.find((l) => l.id === id)?.name;
  const due = order.shipment?.dueAt ?? null;
  const delivered = order.shipment?.deliveredAt ?? null;
  return {
    orderNumber: order.number,
    status: order.status,
    orderedOn: isoDay(order.orderedAt),
    daysSinceOrdered: daysBetween(order.orderedAt, now),
    carrier: order.shipment?.carrier ?? null,
    dueOn: due && isoDay(due),
    daysSinceDue: due && daysBetween(due, now),
    deliveredOn: delivered && isoDay(delivered),
    daysSinceDelivered: delivered && daysBetween(delivered, now),
    // Null when it came and a date is missing: on time is nothing to guess.
    deliveredLate:
      due && delivered
        ? daysBetween(due, delivered) > 0
        : order.status === "delivered"
          ? null
          : false,
    totalCents: order.totalCents,
    refundedCents: order.refundedCents,
    earlierActions: earlier.map(
      ({ createdAt, lines, ...action }): EarlierAction => ({
        ...action,
        daysAgo: daysBetween(createdAt, now),
        ...(inStore &&
          createdAt > wroteAt && {
            afterMessage: true,
            ...(action.kind === "replacement" && {
              items: lines.map(
                (l) =>
                  `${l.quantity} x ${shopName(nameOf(l.lineId) ?? "") ?? "an item"}`,
              ),
            }),
          }),
      }),
    ),
    lines: order.lines.map((l) => ({
      lineId: l.id,
      sku: l.sku,
      name: l.name,
      quantity: l.quantity,
      paidCents: l.unitCents,
      priceTodayCents: l.priceCents,
      finalSale: l.finalSale,
      alreadySettled: settled.get(l.id) ?? 0,
    })),
  };
}

export type ToolResult = {
  content: string;
  isError: boolean;
  /** The agent is finished: it proposed something or a person was asked. */
  done: boolean;
  /** The proposal it made, to be decided on and carried out elsewhere. */
  proposalId?: string;
};
const data = (value: unknown): ToolResult => ({
  content: JSON.stringify(value),
  isError: false,
  done: false,
});
const problem = (content: string): ToolResult => ({
  content,
  isError: true,
  done: false,
});
const finished = (content: string): ToolResult => ({
  content,
  isError: false,
  done: true,
});

/** Parses the model's input. What does not fit becomes a message for the model. */
function parse<T>(
  schema: z.ZodType<T>,
  input: unknown,
): { value: T } | { error: ToolResult } {
  const result = schema.safeParse(input);
  return result.success
    ? { value: result.data }
    : { error: problem(`Bad input. ${z.prettifyError(result.error)}`) };
}

/**
 * Runs one tool call. The customer is the one on the case row, never one the
 * model names. Throws only when something is broken, such as the database.
 */
export async function runTool(
  tx: Tx,
  caseId: string,
  name: string,
  input: unknown,
  now: Date,
): Promise<ToolResult> {
  const [current] = await tx
    .select({ customerId: cases.customerId, wroteAt: cases.createdAt })
    .from(cases)
    .where(eq(cases.id, caseId));
  if (!current) throw new Error("runTool: no such case");
  const { customerId, wroteAt } = current;

  switch (name) {
    case "list_orders":
      return data({
        senderIsCustomer: customerId !== null,
        orders: customerId ? await listOrders(tx, customerId, now) : [],
      });

    case "get_order": {
      const parsed = parse(inputs.get_order, input);
      if ("error" in parsed) return parsed.error;
      const { orderNumber } = parsed.value;
      const number = parseOrderNumber(String(orderNumber));
      const order =
        number && customerId
          ? await orderInFull(tx, customerId, number, now, wroteAt)
          : null;
      return order ? data(order) : problem(`No such order: ${orderNumber}.`);
    }

    case "propose": {
      const parsed = parse(inputs.propose, input);
      if ("error" in parsed) return parsed.error;
      // Proposing carries nothing out: the gate and the executor do that.
      const checked = await checkProposal(tx, caseId, parsed.value);
      if (!checked.ok) return problem(checked.problem);
      const { id } = await saveProposal(tx, caseId, parsed.value, "agent");
      return { ...finished("Done."), proposalId: id };
    }

    case "ask_person": {
      const parsed = parse(inputs.ask_person, input);
      if ("error" in parsed) return parsed.error;
      const [row] = await tx
        .select({ state: cases.state })
        .from(cases)
        .where(eq(cases.id, caseId))
        .for("update");
      if (row.state !== "working")
        return problem(`This case is already ${row.state}.`);
      await tx
        .update(cases)
        .set({ state: "waiting", ask: parsed.value })
        .where(eq(cases.id, caseId));
      return finished("A person has it now.");
    }

    default:
      return problem(`No such tool: ${name}.`);
  }
}
