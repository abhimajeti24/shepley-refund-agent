import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { SampleName } from "../flows/samples.ts";
import type { When } from "../memory/answers.ts";
import type { Kind, OpenQuestion, QuestionFacts } from "../memory/questions.ts";
import type { Days } from "../shop/policy.ts";
import type { Misfit } from "../shopify/order.ts";
import { organization } from "./auth-schema.ts";

// Every table here belongs to one workspace, but for site_stop, and goes with
// it, but for ai_months. Keys start with workspace_id and foreign keys carry it
// too: row-level security alone does not stop a row from pointing at another
// workspace's row, because Postgres checks foreign keys without it. Deleting a
// customer or product that has orders is refused. The policies themselves are in
// drizzle/0001_row_security.sql and drizzle/0005_case_security.sql.

const workspaceId = () =>
  text("workspace_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });
const at = (name: string) => timestamp(name, { withTimezone: true });

export const shopProducts = pgTable(
  "shop_products",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    /** Null when Shopify has none. Two of its variants can have the same one. */
    sku: text("sku"),
    name: text("name").notNull(),
    category: text("category").notNull(),
    /** Null for a copied one: today's price is with each line. */
    priceCents: integer("price_cents"),
    finalSale: boolean("final_sale").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    check("shop_products_workspace", sql`${t.workspaceId} <> ''`),
    check("shop_products_price", sql`${t.priceCents} > 0`),
  ],
);

export const shopCustomers = pgTable(
  "shop_customers",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    createdAt: at("created_at").notNull(),
    /** When the copy of their orders began that is stored. Null in the sample shop. */
    copiedAt: at("copied_at"),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    check("shop_customers_workspace", sql`${t.workspaceId} <> ''`),
  ],
);

export const shopOrders = pgTable(
  "shop_orders",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    number: integer("number").notNull(),
    customerId: text("customer_id").notNull(),
    status: text("status", {
      enum: ["processing", "in_transit", "delivered", "cancelled"],
    }).notNull(),
    totalCents: integer("total_cents").notNull(),
    refundedCents: integer("refunded_cents").notNull().default(0),
    /** Null when it was paid in another way, or Shopify does not say. */
    cardLast4: text("card_last4"),
    /** The Razorpay payment the order was paid with; null for sample orders. */
    paymentRef: text("payment_ref"),
    orderedAt: at("ordered_at").notNull(),
    /** Why Shepley may do nothing about this order. Null when it fits. */
    misfit: text("misfit").array().$type<Misfit[]>(),
    /** It was not in the last copy from Shopify. */
    hidden: boolean("hidden").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    unique("shop_orders_number").on(t.workspaceId, t.number),
    index("shop_orders_customer").on(t.workspaceId, t.customerId),
    foreignKey({
      name: "shop_orders_customer_fk",
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [shopCustomers.workspaceId, shopCustomers.id],
    }),
    check("shop_orders_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "shop_orders_status",
      sql`${t.status} in ('processing', 'in_transit', 'delivered', 'cancelled')`,
    ),
    check(
      "shop_orders_money",
      sql`${t.misfit} is not null or (${t.totalCents} > 0 and ${t.refundedCents} between 0 and ${t.totalCents})`,
    ),
    check("shop_orders_misfit", sql`cardinality(${t.misfit}) > 0`),
  ],
);

export const shopOrderLines = pgTable(
  "shop_order_lines",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    orderId: text("order_id").notNull(),
    productId: text("product_id").notNull(),
    quantity: integer("quantity").notNull(),
    unitCents: integer("unit_cents").notNull(),
    /** What one costs today, as this line was taxed. Null: ask the product. */
    todayCents: integer("today_cents"),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    index("shop_order_lines_order").on(t.workspaceId, t.orderId),
    foreignKey({
      name: "shop_order_lines_order_fk",
      columns: [t.workspaceId, t.orderId],
      foreignColumns: [shopOrders.workspaceId, shopOrders.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "shop_order_lines_product_fk",
      columns: [t.workspaceId, t.productId],
      foreignColumns: [shopProducts.workspaceId, shopProducts.id],
    }),
    check("shop_order_lines_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "shop_order_lines_amounts",
      sql`${t.quantity} > 0 and ${t.unitCents} >= 0`,
    ),
  ],
);

export const shopShipments = pgTable(
  "shop_shipments",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    orderId: text("order_id").notNull(),
    /** This and the next are null when Shopify gives none. */
    carrier: text("carrier"),
    dueAt: at("due_at"),
    deliveredAt: at("delivered_at"),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    index("shop_shipments_order").on(t.workspaceId, t.orderId),
    foreignKey({
      name: "shop_shipments_order_fk",
      columns: [t.workspaceId, t.orderId],
      foreignColumns: [shopOrders.workspaceId, shopOrders.id],
    }).onDelete("cascade"),
    check("shop_shipments_workspace", sql`${t.workspaceId} <> ''`),
  ],
);

/** One customer message and what became of it. */
export const cases = pgTable(
  "cases",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    /** Null when the sender matches no customer. */
    customerId: text("customer_id"),
    fromEmail: text("from_email").notNull(),
    subject: text("subject").notNull(),
    message: text("message").notNull(),
    state: text("state", {
      enum: [
        "working",
        "waiting",
        "executing",
        "in_doubt",
        "closed",
        "taken_over",
      ],
    }).notNull(),
    agentVersion: text("agent_version"),
    reply: text("reply"),
    ask: jsonb("ask"),
    /**
     * Recorded model answers to play back instead of calling the model, for
     * sample cases and tests. flaky: the first try at carrying out the
     * proposal loses its answer after the shop acted. recordedOn: the day of
     * the real run, or null when the turns were written by hand.
     */
    replay: jsonb("replay").$type<{
      turns: unknown[];
      flaky?: boolean;
      source?: "scripted" | "recorded";
      recordedOn?: string | null;
      /** Which sample case this is. Unset on those opened before they had names. */
      sample?: SampleName;
      /** When what followed a no was recorded, and the reason it was given. */
      afterNo?: { recordedOn: string; reason: string };
    }>(),
    /**
     * What it was opened under, for its whole life. The defaults, the built-in
     * ones, are right for a case from before these were kept.
     */
    policyVersion: integer("policy_version").notNull().default(1),
    limitsVersion: integer("limits_version").notNull().default(0),
    createdAt: at("created_at").notNull().defaultNow(),
    /**
     * What tells a repeat, so that it opens no second: the key the shop's own
     * system sent it under, or, marked by `typedKey`, that of the form in which
     * staff typed it. Null for a sample.
     */
    idempotencyKey: text("idempotency_key"),
    /** The durable run that works it. */
    runId: text("run_id"),
    /**
     * When everything the customer wrote, and who they are, was deleted from it.
     * Only `blank_now` in drizzle/0049_blank_now.sql sets this, for `blank_case`
     * or for `pnpm forget`, and from then on the database refuses every change
     * and every addition to the case.
     */
    blankedAt: at("blanked_at"),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    uniqueIndex("cases_idempotency")
      .on(t.workspaceId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    index("cases_customer").on(t.workspaceId, t.customerId),
    foreignKey({
      name: "cases_customer_fk",
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [shopCustomers.workspaceId, shopCustomers.id],
    }),
    check("cases_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "cases_state",
      sql`${t.state} in ('working', 'waiting', 'executing', 'in_doubt', 'closed', 'taken_over')`,
    ),
  ],
);

/** Everything that happened in a case, in order. The app can add to it, never change it. */
export const caseEvents = pgTable(
  "case_events",
  {
    workspaceId: workspaceId(),
    caseId: text("case_id").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind", {
      enum: ["model_turn", "tool_result", "outcome", "decision", "undo"],
    }).notNull(),
    data: jsonb("data").notNull(),
    /** Model cost in millionths of a dollar. */
    costMicros: integer("cost_micros").notNull().default(0),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.caseId, t.seq] }),
    foreignKey({
      name: "case_events_case_fk",
      columns: [t.workspaceId, t.caseId],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    check("case_events_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "case_events_kind",
      sql`${t.kind} in ('model_turn', 'tool_result', 'outcome', 'decision', 'undo')`,
    ),
    check("case_events_cost", sql`${t.costMicros} >= 0`),
  ],
);

const actions = [
  "refund",
  "store_credit",
  "replacement",
  "return_label",
  "cancel_order",
  "reply_only",
] as const;

/** What someone wants done in a case. Never edited: a change is a new row. */
export const proposals = pgTable(
  "proposals",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    caseId: text("case_id").notNull(),
    action: text("action", { enum: actions }).notNull(),
    orderNumber: integer("order_number"),
    lines: jsonb("lines")
      .$type<{ lineId: string; quantity: number }[]>()
      .notNull(),
    amountCents: integer("amount_cents"),
    clauses: jsonb("clauses").$type<string[]>().notNull(),
    reply: text("reply").notNull(),
    /** SHA-256 of what would be done, so an approval binds to exactly this. */
    hash: text("hash").notNull(),
    /** "agent", or the id of the person who wrote it. */
    author: text("author").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    foreignKey({
      name: "proposals_case_fk",
      columns: [t.workspaceId, t.caseId],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    check("proposals_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "proposals_action",
      sql`${t.action} in ('refund', 'store_credit', 'replacement', 'return_label', 'cancel_order', 'reply_only')`,
    ),
    check("proposals_amount", sql`${t.amountCents} > 0`),
  ],
);

/** A question put to a person. Never edited. */
export const asks = pgTable(
  "asks",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    caseId: text("case_id").notNull(),
    /** Null when the agent asked before proposing anything. */
    proposalId: text("proposal_id"),
    /** A gate rule, or the agent's own reason for asking. */
    rule: text("rule").notNull(),
    question: text("question").notNull(),
    found: jsonb("found").$type<string[]>().notNull(),
    wouldDo: text("would_do").notNull(),
    /** The order as it stood when asked, to notice if it changed. */
    facts: jsonb("facts"),
    /** The open questions when the gate asked. Null on other asks, and on those from before they were kept. */
    open: jsonb("open").$type<OpenQuestion[]>(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    index("asks_case").on(t.workspaceId, t.caseId),
    foreignKey({
      name: "asks_case_fk",
      columns: [t.workspaceId, t.caseId],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    foreignKey({
      name: "asks_proposal_fk",
      columns: [t.workspaceId, t.proposalId],
      foreignColumns: [proposals.workspaceId, proposals.id],
    }),
    check("asks_workspace", sql`${t.workspaceId} <> ''`),
  ],
);

/** A mail about an ask, from before it is sent. The app can add one and mark it as done, no more. */
export const askMails = pgTable(
  "ask_mails",
  {
    workspaceId: workspaceId(),
    askId: text("ask_id").notNull(),
    userId: text("user_id").notNull(),
    kind: text("kind", { enum: ["first", "reminder"] }).notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    /** When it was accepted or refused for good. Until then it may be sent again. */
    doneAt: at("done_at"),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.askId, t.userId, t.kind] }),
    foreignKey({
      name: "ask_mails_ask_fk",
      columns: [t.workspaceId, t.askId],
      foreignColumns: [asks.workspaceId, asks.id],
    }),
    check("ask_mails_workspace", sql`${t.workspaceId} <> ''`),
    check("ask_mails_kind", sql`${t.kind} in ('first', 'reminder')`),
  ],
);

/** The answer to an ask. The first answer wins; the key refuses a second. */
export const decisions = pgTable(
  "decisions",
  {
    workspaceId: workspaceId(),
    askId: text("ask_id").notNull(),
    choice: text("choice", {
      enum: ["approve", "change", "decline", "take_over", "went_out"],
    }).notNull(),
    proposalId: text("proposal_id"),
    proposalHash: text("proposal_hash"),
    reason: text("reason"),
    userId: text("user_id").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.askId] }),
    foreignKey({
      name: "decisions_ask_fk",
      columns: [t.workspaceId, t.askId],
      foreignColumns: [asks.workspaceId, asks.id],
    }),
    foreignKey({
      name: "decisions_proposal_fk",
      columns: [t.workspaceId, t.proposalId],
      foreignColumns: [proposals.workspaceId, proposals.id],
    }),
    check("decisions_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "decisions_choice",
      sql`${t.choice} in ('approve', 'change', 'decline', 'take_over', 'went_out')`,
    ),
  ],
);

/** Carrying out one proposal. One row per proposal, so it happens at most once. */
export const executions = pgTable(
  "executions",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    proposalId: text("proposal_id").notNull(),
    state: text("state", {
      enum: ["pending", "done", "in_doubt", "undone", "refused"],
    }).notNull(),
    providerRef: text("provider_ref"),
    /**
     * When its first request to Shopify was about to go out. While it is null
     * nothing was sent. From then on Shopify is asked before anything else.
     */
    sentAt: at("sent_at"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    unique("executions_proposal").on(t.workspaceId, t.proposalId),
    foreignKey({
      name: "executions_proposal_fk",
      columns: [t.workspaceId, t.proposalId],
      foreignColumns: [proposals.workspaceId, proposals.id],
    }),
    check("executions_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "executions_state",
      sql`${t.state} in ('pending', 'done', 'in_doubt', 'undone', 'refused')`,
    ),
  ],
);

/** What the agent may do alone. Never edited: the latest version wins. */
export const limits = pgTable(
  "limits",
  {
    workspaceId: workspaceId(),
    version: integer("version").notNull(),
    values: jsonb("values").notNull(),
    author: text("author").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.version] }),
    check("limits_workspace", sql`${t.workspaceId} <> ''`),
    check("limits_version", sql`${t.version} > 0`),
  ],
);

/** The policy as a shop saved it. Version 1 is built in. Never edited. */
export const policyVersions = pgTable(
  "policy_versions",
  {
    workspaceId: workspaceId(),
    version: integer("version").notNull(),
    days: jsonb("days").$type<Days>().notNull(),
    /** The shop's own clauses, section 8. */
    clauses: jsonb("clauses").$type<string[]>().notNull(),
    author: text("author").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.version] }),
    check("policy_versions_workspace", sql`${t.workspaceId} <> ''`),
    check("policy_versions_version", sql`${t.version} > 1`),
  ],
);

/** One row per workspace. */
export const workspaceSettings = pgTable(
  "workspace_settings",
  {
    workspaceId: workspaceId().primaryKey(),
    paused: boolean("paused").notNull().default(false),
    pausedBy: text("paused_by"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [check("workspace_settings_workspace", sql`${t.workspaceId} <> ''`)],
);

/**
 * The Shopify store of a workspace. A row here makes it one for a real shop,
 * for life: it never gets the sample shop. Only the sign-in role reads and
 * writes the tokens and the state of a connection that was begun. The app reads
 * the rest, and changes nothing but who confirmed the policy.
 */
export const stores = pgTable(
  "stores",
  {
    workspaceId: workspaceId().primaryKey(),
    /** As Shopify names it, like example-store.myshopify.com. */
    address: text("address").notNull().unique("stores_once"),
    /** Null until it was connected. */
    currency: text("currency", { enum: ["USD", "INR"] }),
    /** The shop's at Shopify, which the crew reads: see `shopName`. */
    name: text("name"),
    /** Both encrypted. */
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    accessUntil: at("access_until"),
    refreshUntil: at("refresh_until"),
    connectedAt: at("connected_at"),
    /** When Shopify said that the access is gone for good. */
    lostAt: at("lost_at"),
    /** When we heard that the app was removed, and Shopify refused our access. */
    removedAt: at("removed_at"),
    /**
     * When the admins were told of that, once for each loss. Until `lostToldTo`
     * is null again it only says when somebody set out to: see `tellLost`.
     */
    lostToldAt: at("lost_told_at"),
    /** The ids of who has been told already, while not all have been. */
    lostToldTo: text("lost_told_to").array(),
    /** The connection that was begun last: its hash, who began it, and its end. */
    stateHash: text("state_hash"),
    stateBy: text("state_by"),
    stateUntil: at("state_until"),
    policyConfirmedBy: text("policy_confirmed_by"),
    policyConfirmedAt: at("policy_confirmed_at"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("stores_workspace", sql`${t.workspaceId} <> ''`),
    // One spelling of an address, the one it is looked up in.
    check(
      "stores_address",
      sql`${t.address} = lower(${t.address}) and ${t.address} like '%.myshopify.com'`,
    ),
    check("stores_currency", sql`${t.currency} in ('USD', 'INR')`),
    check("stores_name", sql`char_length(${t.name}) between 1 and 100`),
  ],
);

/**
 * While its one row is there, every real shop is stopped. It is about no shop,
 * so it has no workspace. Only `pnpm stop` writes it.
 */
export const siteStop = pgTable(
  "site_stop",
  {
    one: boolean("one").primaryKey().default(true),
    stoppedAt: at("stopped_at").notNull(),
  },
  (t) => [check("site_stop_one", sql`${t.one}`)],
);

/**
 * The most that a workspace's calls to a model can have cost, each month. No
 * foreign key: a shop that leaves has still spent the money. Only the sign-in
 * role reads and writes it, in src/agent/allowance.ts.
 */
export const aiMonths = pgTable(
  "ai_months",
  {
    workspaceId: text("workspace_id").notNull(),
    /** As 2027-01, in UTC. */
    month: text("month").notNull(),
    /** Millionths of a dollar. */
    bookedMicros: bigint("booked_micros", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.month] }),
    check("ai_months_booked", sql`${t.bookedMicros} >= 0`),
  ],
);

/** Why a case met an order that does not fit. Counted, never changed. */
export const misfits = pgTable(
  "misfits",
  {
    workspaceId: workspaceId(),
    caseId: text("case_id").notNull(),
    reason: text("reason").$type<Misfit>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.caseId, t.reason] }),
    foreignKey({
      name: "misfits_case_fk",
      columns: [t.workspaceId, t.caseId],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    check("misfits_workspace", sql`${t.workspaceId} <> ''`),
  ],
);

/** What was done in the shop. The app can add to it, never change it. */
export const shopActions = pgTable(
  "shop_actions",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    caseId: text("case_id"),
    orderId: text("order_id").notNull(),
    kind: text("kind", {
      enum: [
        "refund",
        "store_credit",
        "replacement",
        "return_label",
        "cancel_order",
      ],
    }).notNull(),
    amountCents: integer("amount_cents"),
    lines: jsonb("lines")
      .$type<{ lineId: string; quantity: number }[]>()
      .notNull(),
    executionId: text("execution_id"),
    /**
     * Ties a person's word that a refund went out to Shopify's own row of it, so
     * that the money counts once. A row is never changed, so whichever is stored
     * later says it: Shopify's names the execution, a word the id of the refund.
     * Null for all else, and always in a sample shop.
     */
    sameAs: text("same_as"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    // One action per case, whatever the code above it does.
    unique("shop_actions_case").on(t.workspaceId, t.caseId),
    // One action per execution, so a retried step cannot act twice.
    unique("shop_actions_execution").on(t.workspaceId, t.executionId),
    foreignKey({
      name: "shop_actions_execution_fk",
      columns: [t.workspaceId, t.executionId],
      foreignColumns: [executions.workspaceId, executions.id],
    }),
    index("shop_actions_order").on(t.workspaceId, t.orderId),
    foreignKey({
      name: "shop_actions_case_fk",
      columns: [t.workspaceId, t.caseId],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    foreignKey({
      name: "shop_actions_order_fk",
      columns: [t.workspaceId, t.orderId],
      foreignColumns: [shopOrders.workspaceId, shopOrders.id],
    }),
    check("shop_actions_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "shop_actions_kind",
      sql`${t.kind} in ('refund', 'store_credit', 'replacement', 'return_label', 'cancel_order')`,
    ),
    check("shop_actions_amount", sql`${t.amountCents} > 0`),
  ],
);

/** A person's answer to a judgement question. Its words and conditions never change. */
export const answers = pgTable(
  "answers",
  {
    workspaceId: workspaceId(),
    /** Short enough for a model to copy. */
    id: text("id")
      .notNull()
      .$defaultFn(() => `ans_${randomUUID().slice(0, 8)}`),
    kind: text("kind").$type<Exclude<Kind, "person_decides">>().notNull(),
    question: text("question").notNull(),
    ruling: text("ruling").notNull(),
    /** What it lets through. */
    actions: jsonb("actions").$type<(typeof actions)[number][]>().notNull(),
    when: jsonb("when").$type<When>().notNull(),
    fromAsk: text("from_ask").notNull(),
    fromCase: text("from_case").notNull(),
    decidedBy: text("decided_by").notNull(),
    policyVersion: integer("policy_version").notNull(),
    /** The policy versions it was confirmed for before this one. */
    earlierVersions: integer("earlier_versions")
      .array()
      .notNull()
      .default(sql`'{}'`),
    reviewOn: at("review_on").notNull(),
    /** The answer this one was edited from. */
    replaces: text("replaces"),
    retiredAt: at("retired_at"),
    retiredBy: text("retired_by"),
    wrongAt: at("wrong_at"),
    wrongBy: text("wrong_by"),
    wrongCase: text("wrong_case"),
    confirmedBy: text("confirmed_by"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    foreignKey({
      name: "answers_ask_fk",
      columns: [t.workspaceId, t.fromAsk],
      foreignColumns: [asks.workspaceId, asks.id],
    }),
    foreignKey({
      name: "answers_case_fk",
      columns: [t.workspaceId, t.fromCase],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    foreignKey({
      name: "answers_replaces_fk",
      columns: [t.workspaceId, t.replaces],
      foreignColumns: [t.workspaceId, t.id],
    }),
    foreignKey({
      name: "answers_wrong_case_fk",
      columns: [t.workspaceId, t.wrongCase],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    check("answers_workspace", sql`${t.workspaceId} <> ''`),
    check(
      "answers_kind",
      sql`${t.kind} in ('late_parcel', 'final_sale_damage', 'policy_silent', 'policy_conflict')`,
    ),
    check(
      "answers_question",
      sql`char_length(${t.question}) between 1 and 300`,
    ),
    check("answers_ruling", sql`char_length(${t.ruling}) between 1 and 300`),
  ],
);

/** Each proposal that acted on a saved answer. The app can add to it, never change it. */
export const answerUses = pgTable(
  "answer_uses",
  {
    workspaceId: workspaceId(),
    answerId: text("answer_id").notNull(),
    proposalId: text("proposal_id").notNull(),
    caseId: text("case_id").notNull(),
    /** The facts its conditions held on. */
    facts: jsonb("facts").$type<QuestionFacts>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.answerId, t.proposalId] }),
    foreignKey({
      name: "answer_uses_answer_fk",
      columns: [t.workspaceId, t.answerId],
      foreignColumns: [answers.workspaceId, answers.id],
    }),
    foreignKey({
      name: "answer_uses_proposal_fk",
      columns: [t.workspaceId, t.proposalId],
      foreignColumns: [proposals.workspaceId, proposals.id],
    }),
    foreignKey({
      name: "answer_uses_case_fk",
      columns: [t.workspaceId, t.caseId],
      foreignColumns: [cases.workspaceId, cases.id],
    }),
    check("answer_uses_workspace", sql`${t.workspaceId} <> ''`),
  ],
);
