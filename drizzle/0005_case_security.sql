-- The same wall as 0001, for the case tables. Written by hand.
-- No UPDATE or DELETE on history: the app can add to it, never change it.
GRANT SELECT, INSERT, UPDATE ON cases TO shepley_app;
--> statement-breakpoint
ALTER TABLE cases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cases FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON cases TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT ON case_events TO shepley_app;
--> statement-breakpoint
ALTER TABLE case_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE case_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON case_events TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT ON shop_actions TO shepley_app;
--> statement-breakpoint
ALTER TABLE shop_actions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shop_actions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON shop_actions TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
