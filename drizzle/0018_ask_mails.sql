CREATE TABLE "ask_mails" (
	"workspace_id" text NOT NULL,
	"ask_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "ask_mails_workspace_id_ask_id_user_id_kind_pk" PRIMARY KEY("workspace_id","ask_id","user_id","kind"),
	CONSTRAINT "ask_mails_workspace" CHECK ("ask_mails"."workspace_id" <> ''),
	CONSTRAINT "ask_mails_kind" CHECK ("ask_mails"."kind" in ('first', 'reminder'))
);
--> statement-breakpoint
ALTER TABLE "auth"."member" ADD COLUMN "ask_mail" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ask_mails" ADD CONSTRAINT "ask_mails_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ask_mails" ADD CONSTRAINT "ask_mails_ask_fk" FOREIGN KEY ("workspace_id","ask_id") REFERENCES "public"."asks"("workspace_id","id") ON DELETE no action ON UPDATE no action;