CREATE TABLE "auth"."subscription" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"status" text NOT NULL,
	"current_end" timestamp with time zone,
	"url" text NOT NULL,
	"cancel_asked_at" timestamp with time zone,
	"cancel_known_at" timestamp with time zone,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth"."subscription" ADD CONSTRAINT "subscription_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_organization_id_idx" ON "auth"."subscription" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_one_going_on" ON "auth"."subscription" USING btree ("organization_id") WHERE "auth"."subscription"."status" not in ('cancelled', 'completed', 'expired');