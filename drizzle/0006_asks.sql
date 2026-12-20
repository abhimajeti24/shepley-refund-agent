CREATE TABLE "asks" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"case_id" text NOT NULL,
	"proposal_id" text,
	"rule" text NOT NULL,
	"question" text NOT NULL,
	"found" jsonb NOT NULL,
	"would_do" text NOT NULL,
	"facts" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asks_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "asks_workspace" CHECK ("asks"."workspace_id" <> '')
);
--> statement-breakpoint
CREATE TABLE "decisions" (
	"workspace_id" text NOT NULL,
	"ask_id" text NOT NULL,
	"choice" text NOT NULL,
	"proposal_id" text,
	"proposal_hash" text,
	"reason" text,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "decisions_workspace_id_ask_id_pk" PRIMARY KEY("workspace_id","ask_id"),
	CONSTRAINT "decisions_workspace" CHECK ("decisions"."workspace_id" <> ''),
	CONSTRAINT "decisions_choice" CHECK ("decisions"."choice" in ('approve', 'change', 'decline', 'take_over'))
);
--> statement-breakpoint
CREATE TABLE "executions" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"proposal_id" text NOT NULL,
	"state" text NOT NULL,
	"provider_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "executions_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "executions_proposal" UNIQUE("workspace_id","proposal_id"),
	CONSTRAINT "executions_workspace" CHECK ("executions"."workspace_id" <> ''),
	CONSTRAINT "executions_state" CHECK ("executions"."state" in ('pending', 'done', 'in_doubt', 'undone', 'refused'))
);
--> statement-breakpoint
CREATE TABLE "limits" (
	"workspace_id" text NOT NULL,
	"version" integer NOT NULL,
	"values" jsonb NOT NULL,
	"author" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "limits_workspace_id_version_pk" PRIMARY KEY("workspace_id","version"),
	CONSTRAINT "limits_workspace" CHECK ("limits"."workspace_id" <> ''),
	CONSTRAINT "limits_version" CHECK ("limits"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"case_id" text NOT NULL,
	"action" text NOT NULL,
	"order_number" integer,
	"lines" jsonb NOT NULL,
	"amount_cents" integer,
	"clauses" jsonb NOT NULL,
	"reply" text NOT NULL,
	"hash" text NOT NULL,
	"author" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proposals_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "proposals_workspace" CHECK ("proposals"."workspace_id" <> ''),
	CONSTRAINT "proposals_action" CHECK ("proposals"."action" in ('refund', 'store_credit', 'replacement', 'return_label', 'cancel_order', 'reply_only')),
	CONSTRAINT "proposals_amount" CHECK ("proposals"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "workspace_settings" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"paused_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_settings_workspace" CHECK ("workspace_settings"."workspace_id" <> '')
);
--> statement-breakpoint
ALTER TABLE "cases" DROP CONSTRAINT "cases_state";--> statement-breakpoint
ALTER TABLE "shop_actions" ADD COLUMN "execution_id" text;--> statement-breakpoint
ALTER TABLE "asks" ADD CONSTRAINT "asks_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asks" ADD CONSTRAINT "asks_case_fk" FOREIGN KEY ("workspace_id","case_id") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asks" ADD CONSTRAINT "asks_proposal_fk" FOREIGN KEY ("workspace_id","proposal_id") REFERENCES "public"."proposals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_ask_fk" FOREIGN KEY ("workspace_id","ask_id") REFERENCES "public"."asks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_proposal_fk" FOREIGN KEY ("workspace_id","proposal_id") REFERENCES "public"."proposals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_proposal_fk" FOREIGN KEY ("workspace_id","proposal_id") REFERENCES "public"."proposals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "limits" ADD CONSTRAINT "limits_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_case_fk" FOREIGN KEY ("workspace_id","case_id") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_settings" ADD CONSTRAINT "workspace_settings_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asks_case" ON "asks" USING btree ("workspace_id","case_id");--> statement-breakpoint
ALTER TABLE "shop_actions" ADD CONSTRAINT "shop_actions_execution_fk" FOREIGN KEY ("workspace_id","execution_id") REFERENCES "public"."executions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_actions" ADD CONSTRAINT "shop_actions_execution" UNIQUE("workspace_id","execution_id");--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_state" CHECK ("cases"."state" in ('working', 'waiting', 'executing', 'in_doubt', 'closed', 'taken_over'));