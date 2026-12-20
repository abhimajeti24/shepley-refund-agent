DROP INDEX "auth"."member_user_id_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "member_one_workspace" ON "auth"."member" USING btree ("user_id");