ALTER TABLE "stores" ADD COLUMN "lost_told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stores" ADD COLUMN "lost_told_to" text[];