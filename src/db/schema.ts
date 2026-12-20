import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { organization } from "./auth-schema.ts";

// Every table here belongs to one workspace. Keys start with workspace_id and
// foreign keys carry it too: row-level security alone does not stop a row from
// pointing at another workspace's row, because Postgres checks foreign keys
// without it. Deleting a customer or product that has orders is refused.
// The policies themselves are in drizzle/0001_row_security.sql.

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
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    category: text("category").notNull(),
    priceCents: integer("price_cents").notNull(),
    finalSale: boolean("final_sale").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.id] }),
    unique("shop_products_sku").on(t.workspaceId, t.sku),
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
      enum: ["processing", "in_transit", "delivered"],
    }).notNull(),
    totalCents: integer("total_cents").notNull(),
    refundedCents: integer("refunded_cents").notNull().default(0),
    cardLast4: text("card_last4").notNull(),
    orderedAt: at("ordered_at").notNull(),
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
      sql`${t.status} in ('processing', 'in_transit', 'delivered')`,
    ),
    check(
      "shop_orders_money",
      sql`${t.totalCents} > 0 and ${t.refundedCents} between 0 and ${t.totalCents}`,
    ),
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
      sql`${t.quantity} > 0 and ${t.unitCents} > 0`,
    ),
  ],
);

export const shopShipments = pgTable(
  "shop_shipments",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    orderId: text("order_id").notNull(),
    carrier: text("carrier").notNull(),
    dueAt: at("due_at").notNull(),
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
