DROP INDEX "auth"."subscription_one_going_on";--> statement-breakpoint
ALTER TABLE "auth"."closing" ADD COLUMN "subscription_live" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "auth"."subscription" ADD COLUMN "live" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_one_going_on" ON "auth"."subscription" USING btree ("organization_id","live") WHERE "auth"."subscription"."status" not in ('cancelled', 'completed', 'expired');