CREATE TABLE "stores" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"currency" text,
	"access_token" text,
	"refresh_token" text,
	"access_until" timestamp with time zone,
	"refresh_until" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"lost_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"state_hash" text,
	"state_by" text,
	"state_until" timestamp with time zone,
	"policy_confirmed_by" text,
	"policy_confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stores_once" UNIQUE("address"),
	CONSTRAINT "stores_workspace" CHECK ("stores"."workspace_id" <> ''),
	CONSTRAINT "stores_address" CHECK ("stores"."address" = lower("stores"."address") and "stores"."address" like '%.myshopify.com'),
	CONSTRAINT "stores_currency" CHECK ("stores"."currency" in ('USD', 'INR'))
);
--> statement-breakpoint
ALTER TABLE "auth"."invite" ADD COLUMN "store" text;--> statement-breakpoint
ALTER TABLE "auth"."invite" ADD COLUMN "role" text;--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth"."invite" ADD CONSTRAINT "invite_store" CHECK ("auth"."invite"."store" = lower("auth"."invite"."store") and "auth"."invite"."store" like '%.myshopify.com');--> statement-breakpoint
ALTER TABLE "auth"."invite" ADD CONSTRAINT "invite_role" CHECK ("auth"."invite"."role" in ('viewer', 'approver', 'admin'));--> statement-breakpoint
ALTER TABLE "auth"."invite" ADD CONSTRAINT "invite_whole" CHECK (("auth"."invite"."store" is null) = ("auth"."invite"."role" is null));