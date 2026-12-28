-- Why a case met an order that does not fit. Written by hand.
-- The same wall as 0019. One is added and counted, never changed or forgotten.
GRANT SELECT, INSERT ON misfits TO shepley_app;
--> statement-breakpoint
ALTER TABLE misfits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE misfits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON misfits TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
