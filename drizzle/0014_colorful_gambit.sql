CREATE TABLE "policy_versions" (
	"workspace_id" text NOT NULL,
	"version" integer NOT NULL,
	"days" jsonb NOT NULL,
	"clauses" jsonb NOT NULL,
	"author" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policy_versions_workspace_id_version_pk" PRIMARY KEY("workspace_id","version"),
	CONSTRAINT "policy_versions_workspace" CHECK ("policy_versions"."workspace_id" <> ''),
	CONSTRAINT "policy_versions_version" CHECK ("policy_versions"."version" > 1)
);
--> statement-breakpoint
ALTER TABLE "answers" ADD COLUMN "earlier_versions" integer[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "policy_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "limits_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;