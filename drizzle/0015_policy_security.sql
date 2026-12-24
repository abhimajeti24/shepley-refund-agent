-- The same wall as 0012, for policy versions. Written by hand.
-- A saved version is never changed. A saved answer may also take note of the
-- versions it was confirmed for before.
GRANT SELECT, INSERT ON policy_versions TO shepley_app;
--> statement-breakpoint
GRANT UPDATE (earlier_versions) ON answers TO shepley_app;
--> statement-breakpoint
ALTER TABLE policy_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE policy_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON policy_versions TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
