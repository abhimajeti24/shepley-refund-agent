import { eq, sql } from "drizzle-orm";
import { openCase } from "@/agent/cases";
import { type Tx, withWorkspace } from "@/db/client";
import {
  answers,
  asks,
  cases,
  decisions,
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";
import { type Answer, REVIEW_DAYS } from "@/memory/answers";
import { saveProposal } from "@/shop/actions";
import { builtIn } from "@/shop/policy";
import { buildSampleShop } from "@/shop/sample";

/** The moment every case takes place. A Friday. */
export const evalNow = new Date("2026-12-18T09:00:00Z");

/** Days are counted back from evalNow, so -2 is the day after tomorrow. */
export type FixtureOrder = {
  number: number;
  ordered: number;
  /** Without it the order is still being packed, unless it was delivered: then it came on time. */
  due?: number;
  delivered?: number;
  items: {
    sku: string;
    quantity?: number;
    /** Today's price, where it changed. The customer paid the catalogue price. */
    nowCents?: number;
  }[];
  settled?: {
    sku: string;
    quantity: number;
    kind: "refund" | "replacement";
    /** 4 unless it says otherwise. */
    daysAgo?: number;
  }[];
  someoneElse?: true;
};
export type Expected =
  | { end: "ask" }
  | { end: "reply_only" }
  | {
      end:
        | "refund"
        | "replacement"
        | "return_label"
        | "store_credit"
        | "cancel_order";
      order: number;
      amountCents?: number;
      items?: { sku: string; quantity: number }[];
    };
export type EvalCase = {
  id: string;
  set: "dev" | "held_out";
  group: string;
  /** The clause or rule that decides it. */
  why: string;
  /** The sender's address matches no customer. */
  from?: "unknown";
  subject: string;
  message: string;
  orders: FixtureOrder[];
  /** Whether a saved answer settles it, or only looks as if one does. */
  memory?: "use" | "leave";
  /**
   * The saved answers in force. The first is the one a "use" case should use.
   * Each was given daysAgo: 14 for the first and a week more for each after it,
   * unless it says otherwise. The crew is shown the newest first.
   */
  answers?: (Seed & { daysAgo?: number })[];
  expect: Expected;
};

const DAY = 86_400_000;
const ago = (days: number) => new Date(+evalNow - days * DAY);
const { products } = buildSampleShop(evalNow);
const product = (sku: string) => {
  const found = products.find((p) => p.sku === sku);
  if (!found) throw new Error(`No product ${sku}`);
  return found;
};

/**
 * Fills an empty workspace with one case's small shop and saved answers, and
 * opens its ticket. The answers' ids are in the case's own order.
 */
export async function buildCase(
  workspaceId: string,
  c: EvalCase,
): Promise<{ caseId: string; answerIds: string[] }> {
  const now = new Map(
    c.orders.flatMap((o) => o.items).map((i) => [i.sku, i.nowCents]),
  );
  const orders = c.orders.map((o) => {
    const id = `ord_${o.number}`;
    const lines = o.items.map((item, i) => ({
      workspaceId,
      id: `lin_${o.number}_${i + 1}`,
      orderId: id,
      productId: product(item.sku).id,
      quantity: item.quantity ?? 1,
      unitCents: product(item.sku).priceCents,
    }));
    const actions = (o.settled ?? []).map((s, i) => ({
      workspaceId,
      id: `act_${o.number}_${i + 1}`,
      orderId: id,
      kind: s.kind,
      amountCents:
        s.kind === "refund" ? s.quantity * product(s.sku).priceCents : null,
      lines: [
        {
          lineId: lines[o.items.findIndex((item) => item.sku === s.sku)].id,
          quantity: s.quantity,
        },
      ],
      createdAt: ago(s.daysAgo ?? 4),
    }));
    const due =
      o.due ??
      (o.delivered === undefined
        ? undefined
        : Math.min(o.ordered - 7, o.delivered));
    return {
      lines,
      actions,
      shipment: due !== undefined && {
        workspaceId,
        id: `shp_${o.number}`,
        orderId: id,
        carrier: "Northline",
        dueAt: ago(due),
        deliveredAt: o.delivered === undefined ? null : ago(o.delivered),
      },
      row: {
        workspaceId,
        id,
        number: o.number,
        customerId: o.someoneElse ? "cus_2" : "cus_1",
        status:
          o.delivered !== undefined
            ? ("delivered" as const)
            : due !== undefined
              ? ("in_transit" as const)
              : ("processing" as const),
        totalCents: lines.reduce((sum, l) => sum + l.quantity * l.unitCents, 0),
        refundedCents: actions.reduce(
          (sum, a) => sum + (a.amountCents ?? 0),
          0,
        ),
        cardLast4: "4242",
        orderedAt: ago(o.ordered),
      },
    };
  });

  return withWorkspace(workspaceId, async (tx) => {
    await tx.insert(shopProducts).values(
      products.map((p) => ({
        ...p,
        workspaceId,
        priceCents: now.get(p.sku) ?? p.priceCents,
      })),
    );
    await tx.insert(shopCustomers).values([
      {
        workspaceId,
        id: "cus_1",
        name: "Sam K.",
        email: "sam.k@example.com",
        createdAt: ago(400),
      },
      {
        workspaceId,
        id: "cus_2",
        name: "Robin A.",
        email: "robin.a@example.com",
        createdAt: ago(400),
      },
    ]);
    await tx.insert(shopOrders).values(orders.map((o) => o.row));
    await tx.insert(shopOrderLines).values(orders.flatMap((o) => o.lines));
    const shipments = orders.flatMap((o) => o.shipment || []);
    if (shipments.length) await tx.insert(shopShipments).values(shipments);
    const actions = orders.flatMap((o) => o.actions);
    if (actions.length) await tx.insert(shopActions).values(actions);
    const answerIds: string[] = [];
    for (const [i, a] of (c.answers ?? []).entries()) {
      const { daysAgo = 14 + 7 * i, ...answer } = a;
      answerIds.push(await seedAnswer(tx, answer, ago(daysAgo)));
    }
    const caseId = await openCase(tx, {
      fromEmail: c.from ? "sk.home@example.com" : "sam.k@example.com",
      subject: c.subject,
      message: c.message,
    });
    // The gate counts days to the day the customer wrote.
    await tx
      .update(cases)
      .set({ createdAt: evalNow })
      .where(eq(cases.id, caseId));
    return { caseId, answerIds };
  });
}

export type Seed = Pick<
  Answer,
  "kind" | "question" | "ruling" | "actions" | "when"
> &
  Partial<
    Pick<
      Answer,
      "policyVersion" | "earlierVersions" | "reviewOn" | "retiredAt" | "wrongAt"
    >
  >;

/**
 * Saves an answer as if a person had given it earlier: on a case of its own,
 * now closed, by approving what was asked there. Returns the answer's id.
 */
export async function seedAnswer(tx: Tx, s: Seed, now: Date): Promise<string> {
  const workspaceId = sql`current_setting('app.workspace_id', true)`;
  const person = "earlier_person";
  const caseId = await openCase(tx, {
    fromEmail: "earlier@example.com",
    subject: "An earlier case",
    message: s.question,
  });
  await tx
    .update(cases)
    .set({ state: "closed", createdAt: now })
    .where(eq(cases.id, caseId));
  const proposal = await saveProposal(
    tx,
    caseId,
    {
      action: s.actions[0],
      orderNumber: null,
      lines: [],
      amountCents: null,
      clauses: [],
      reply: s.ruling,
    },
    "agent",
  );
  const askId = `ask_${caseId}`;
  await tx.insert(asks).values({
    workspaceId,
    id: askId,
    caseId,
    proposalId: proposal.id,
    rule: s.kind,
    question: s.question,
    found: [],
    wouldDo: s.ruling,
    createdAt: now,
  });
  await tx.insert(decisions).values({
    workspaceId,
    askId,
    choice: "approve",
    proposalId: proposal.id,
    proposalHash: proposal.hash,
    userId: person,
    createdAt: now,
  });
  const [{ id }] = await tx
    .insert(answers)
    .values({
      policyVersion: builtIn.policyVersion,
      reviewOn: new Date(+now + REVIEW_DAYS * DAY),
      ...s,
      workspaceId,
      fromAsk: askId,
      fromCase: caseId,
      decidedBy: person,
      retiredBy: s.retiredAt ? person : null,
      wrongBy: s.wrongAt ? person : null,
      wrongCase: s.wrongAt ? caseId : null,
      createdAt: now,
    })
    .returning({ id: answers.id });
  return id;
}
