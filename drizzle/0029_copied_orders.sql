CREATE TABLE "misfits" (
	"workspace_id" text NOT NULL,
	"case_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "misfits_workspace_id_case_id_reason_pk" PRIMARY KEY("workspace_id","case_id","reason"),
	CONSTRAINT "misfits_workspace" CHECK ("misfits"."workspace_id" <> '')
);
--> statement-breakpoint
ALTER TABLE "shop_products" DROP CONSTRAINT "shop_products_sku";--> statement-breakpoint
ALTER TABLE "shop_order_lines" DROP CONSTRAINT "shop_order_lines_amounts";--> statement-breakpoint
ALTER TABLE "shop_orders" DROP CONSTRAINT "shop_orders_money";--> statement-breakpoint
ALTER TABLE "shop_orders" ALTER COLUMN "card_last4" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_products" ALTER COLUMN "sku" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_products" ALTER COLUMN "price_cents" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_shipments" ALTER COLUMN "carrier" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_shipments" ALTER COLUMN "due_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_customers" ADD COLUMN "copied_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shop_order_lines" ADD COLUMN "today_cents" integer;--> statement-breakpoint
ALTER TABLE "shop_orders" ADD COLUMN "misfit" text[];--> statement-breakpoint
ALTER TABLE "shop_orders" ADD COLUMN "hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "misfits" ADD CONSTRAINT "misfits_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "misfits" ADD CONSTRAINT "misfits_case_fk" FOREIGN KEY ("workspace_id","case_id") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_order_lines" ADD CONSTRAINT "shop_order_lines_amounts" CHECK ("shop_order_lines"."quantity" > 0 and "shop_order_lines"."unit_cents" >= 0);--> statement-breakpoint
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_misfit" CHECK (cardinality("shop_orders"."misfit") > 0);--> statement-breakpoint
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_money" CHECK ("shop_orders"."misfit" is not null or ("shop_orders"."total_cents" > 0 and "shop_orders"."refunded_cents" between 0 and "shop_orders"."total_cents"));