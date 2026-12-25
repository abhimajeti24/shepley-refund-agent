CREATE TABLE "auth"."closing" (
	"id" text PRIMARY KEY NOT NULL,
	"hooks" jsonb NOT NULL,
	"run_ids" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
