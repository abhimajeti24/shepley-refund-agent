ALTER TABLE "case_events" DROP CONSTRAINT "case_events_kind";--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "replay" jsonb;--> statement-breakpoint
ALTER TABLE "case_events" ADD CONSTRAINT "case_events_kind" CHECK ("case_events"."kind" in ('model_turn', 'tool_result', 'outcome', 'decision'));