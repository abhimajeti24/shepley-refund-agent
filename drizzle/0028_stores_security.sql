-- Which Shopify store a workspace is for. Written by hand.
-- The same wall as 0019 for the app, and it reads no token and nothing of a
-- connection that was begun: a query that names one of those columns, or all of
-- them, is refused. It changes nothing but who confirmed the policy, and when.
GRANT SELECT (workspace_id, address, currency, access_until, refresh_until, connected_at, lost_at, removed_at, policy_confirmed_by, policy_confirmed_at, created_at) ON stores TO shepley_app;
--> statement-breakpoint
GRANT UPDATE (policy_confirmed_by, policy_confirmed_at) ON stores TO shepley_app;
--> statement-breakpoint
-- The sign-in role finds a store before its workspace is known, and handles the
-- tokens. This is the one table of a shop that it reaches. None is deleted: a
-- store goes when its workspace does.
GRANT USAGE ON SCHEMA public TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON stores TO shepley_auth;
--> statement-breakpoint
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE stores FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON stores TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY sign_in ON stores TO shepley_auth USING (true) WITH CHECK (true);
