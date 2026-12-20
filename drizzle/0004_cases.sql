CREATE TABLE "case_events" (
	"workspace_id" text NOT NULL,
	"case_id" text NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"cost_micros" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "case_events_workspace_id_case_id_seq_pk" PRIMARY KEY("workspace_id","case_id","seq"),
	CONSTRAINT "case_events_workspace" CHECK ("case_events"."workspace_id" <> ''),
	CONSTRAINT "case_events_kind" CHECK ("case_events"."kind" in ('model_turn', 'tool_result', 'outcome')),
	CONSTRAINT "case_events_cost" CHECK ("case_events"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"customer_id" text,
	"from_email" text NOT NULL,
	"subject" text NOT NULL,
	"message" text NOT NULL,
	"state" text NOT NULL,
	"agent_version" text,
	"reply" text,
	"ask" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cases_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "cases_workspace" CHECK ("cases"."workspace_id" <> ''),
	CONSTRAINT "cases_state" CHECK ("cases"."state" in ('working', 'waiting', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "shop_actions" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"case_id" text,
	"order_id" text NOT NULL,
	"kind" text NOT NULL,
	"amount_cents" integer,
	"lines" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_actions_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "shop_actions_case" UNIQUE("workspace_id","case_id"),
	CONSTRAINT "shop_actions_workspace" CHECK ("shop_actions"."workspace_id" <> ''),
	CONSTRAINT "shop_actions_kind" CHECK ("shop_actions"."kind" in ('refund', 'store_credit', 'replacement', 'return_label', 'cancel_order')),
	CONSTRAINT "shop_actions_amount" CHECK ("shop_actions"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "shop_orders" DROP CONSTRAINT "shop_orders_status";--> statement-breakpoint
ALTER TABLE "case_events" ADD CONSTRAINT "case_events_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_events" ADD CONSTRAINT "case_events_case_fk" FOREIGN KEY ("workspace_id","case_id") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_customer_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."shop_customers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_actions" ADD CONSTRAINT "shop_actions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_actions" ADD CONSTRAINT "shop_actions_case_fk" FOREIGN KEY ("workspace_id","case_id") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_actions" ADD CONSTRAINT "shop_actions_order_fk" FOREIGN KEY ("workspace_id","order_id") REFERENCES "public"."shop_orders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cases_customer" ON "cases" USING btree ("workspace_id","customer_id");--> statement-breakpoint
CREATE INDEX "shop_actions_order" ON "shop_actions" USING btree ("workspace_id","order_id");--> statement-breakpoint
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_status" CHECK ("shop_orders"."status" in ('processing', 'in_transit', 'delivered', 'cancelled'));