CREATE TABLE "ai_months" (
	"workspace_id" text NOT NULL,
	"month" text NOT NULL,
	"booked_micros" bigint NOT NULL,
	CONSTRAINT "ai_months_workspace_id_month_pk" PRIMARY KEY("workspace_id","month"),
	CONSTRAINT "ai_months_booked" CHECK ("ai_months"."booked_micros" >= 0)
);
