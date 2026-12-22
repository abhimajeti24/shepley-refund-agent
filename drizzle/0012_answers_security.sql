-- The same wall as 0001, 0005 and 0007, for saved answers and their uses. Written by hand.
-- A saved answer's words, actions and conditions never change. It may only be
-- retired, marked wrong, or confirmed for another policy version and review date.
GRANT SELECT, INSERT ON answers TO shepley_app;
--> statement-breakpoint
GRANT UPDATE (retired_at, retired_by, wrong_at, wrong_by, wrong_case, policy_version, review_on, confirmed_by) ON answers TO shepley_app;
--> statement-breakpoint
ALTER TABLE answers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE answers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON answers TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT ON answer_uses TO shepley_app;
--> statement-breakpoint
ALTER TABLE answer_uses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE answer_uses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON answer_uses TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
