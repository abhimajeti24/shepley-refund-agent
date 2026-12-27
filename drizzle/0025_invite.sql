CREATE TABLE "auth"."invite" (
	"email" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invite_lower" CHECK ("auth"."invite"."email" = lower("auth"."invite"."email"))
);
