CREATE TABLE "answer_uses" (
	"workspace_id" text NOT NULL,
	"answer_id" text NOT NULL,
	"proposal_id" text NOT NULL,
	"case_id" text NOT NULL,
	"facts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_uses_workspace_id_answer_id_proposal_id_pk" PRIMARY KEY("workspace_id","answer_id","proposal_id"),
	CONSTRAINT "answer_uses_workspace" CHECK ("answer_uses"."workspace_id" <> '')
);
--> statement-breakpoint
CREATE TABLE "answers" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"question" text NOT NULL,
	"ruling" text NOT NULL,
	"actions" jsonb NOT NULL,
	"when" jsonb NOT NULL,
	"from_ask" text NOT NULL,
	"from_case" text NOT NULL,
	"decided_by" text NOT NULL,
	"policy_version" integer NOT NULL,
	"review_on" timestamp with time zone NOT NULL,
	"replaces" text,
	"retired_at" timestamp with time zone,
	"retired_by" text,
	"wrong_at" timestamp with time zone,
	"wrong_by" text,
	"wrong_case" text,
	"confirmed_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answers_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "answers_workspace" CHECK ("answers"."workspace_id" <> ''),
	CONSTRAINT "answers_kind" CHECK ("answers"."kind" in ('late_parcel', 'final_sale_damage', 'policy_silent', 'policy_conflict')),
	CONSTRAINT "answers_question" CHECK (char_length("answers"."question") between 1 and 300),
	CONSTRAINT "answers_ruling" CHECK (char_length("answers"."ruling") between 1 and 300)
);
--> statement-breakpoint
ALTER TABLE "asks" ADD COLUMN "open" jsonb;--> statement-breakpoint
ALTER TABLE "answer_uses" ADD CONSTRAINT "answer_uses_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_uses" ADD CONSTRAINT "answer_uses_answer_fk" FOREIGN KEY ("workspace_id","answer_id") REFERENCES "public"."answers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_uses" ADD CONSTRAINT "answer_uses_proposal_fk" FOREIGN KEY ("workspace_id","proposal_id") REFERENCES "public"."proposals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_uses" ADD CONSTRAINT "answer_uses_case_fk" FOREIGN KEY ("workspace_id","case_id") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "auth"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_ask_fk" FOREIGN KEY ("workspace_id","from_ask") REFERENCES "public"."asks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_case_fk" FOREIGN KEY ("workspace_id","from_case") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_replaces_fk" FOREIGN KEY ("workspace_id","replaces") REFERENCES "public"."answers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_wrong_case_fk" FOREIGN KEY ("workspace_id","wrong_case") REFERENCES "public"."cases"("workspace_id","id") ON DELETE no action ON UPDATE no action;