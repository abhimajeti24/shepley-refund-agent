-- The same wall as 0001 and 0005, for asks and what follows them. Written by hand.
-- Proposals, asks, decisions and limits are never edited: a change is a new row.
-- An execution may only move its state; what it carries out never changes.
GRANT SELECT, INSERT ON proposals TO shepley_app;
--> statement-breakpoint
ALTER TABLE proposals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE proposals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON proposals TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT ON asks TO shepley_app;
--> statement-breakpoint
ALTER TABLE asks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE asks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON asks TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT ON decisions TO shepley_app;
--> statement-breakpoint
ALTER TABLE decisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE decisions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON decisions TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT ON executions TO shepley_app;
--> statement-breakpoint
GRANT UPDATE (state, provider_ref, updated_at) ON executions TO shepley_app;
--> statement-breakpoint
ALTER TABLE executions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE executions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON executions TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT ON limits TO shepley_app;
--> statement-breakpoint
ALTER TABLE limits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE limits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON limits TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON workspace_settings TO shepley_app;
--> statement-breakpoint
ALTER TABLE workspace_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE workspace_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON workspace_settings TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
