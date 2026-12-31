ALTER TABLE "stores" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_name" CHECK (char_length("stores"."name") between 1 and 100);