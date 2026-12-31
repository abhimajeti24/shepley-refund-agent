-- What the calls to a model can have cost. Written by hand.
-- Only the sign-in role books and corrects it, across all shops, as one limit is
-- for the whole site. The app role has no right on it: whoever got hold of the app
-- role could not give a shop more than it may spend. Nobody deletes a month.
GRANT SELECT, INSERT, UPDATE ON ai_months TO shepley_auth;
--> statement-breakpoint
ALTER TABLE ai_months ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ai_months FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY sign_in ON ai_months TO shepley_auth USING (true) WITH CHECK (true);
--> statement-breakpoint
-- Row security is forced on the owner of the tables too, and `pnpm spend` reads
-- as that owner. One who may not pass over it would be shown an empty table.
CREATE POLICY owner ON ai_months FOR SELECT TO CURRENT_USER USING (true);
--> statement-breakpoint
-- Before every call it looks whether the site is stopped. It cannot write that.
GRANT SELECT ON site_stop TO shepley_auth;
--> statement-breakpoint
CREATE POLICY sign_in ON site_stop FOR SELECT TO shepley_auth USING (true);
