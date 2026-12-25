-- The same wall as 0015, for mails about asks. Written by hand.
-- A mail may be marked as done. Nothing else about it changes, and none is forgotten.
GRANT SELECT, INSERT ON ask_mails TO shepley_app;
--> statement-breakpoint
GRANT UPDATE (done_at) ON ask_mails TO shepley_app;
--> statement-breakpoint
ALTER TABLE ask_mails ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ask_mails FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON ask_mails TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
