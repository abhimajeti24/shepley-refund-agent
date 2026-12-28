-- The switch that stops every real shop. Written by hand.
-- It is about no shop, so it has no workspace, and every workspace sees it. The
-- app reads it and can never write it: whoever broke into the app could neither
-- stop the shops nor let them go on. The sign-in role has no right to it at all.
GRANT SELECT ON site_stop TO shepley_app;
--> statement-breakpoint
ALTER TABLE site_stop ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE site_stop FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY everyone ON site_stop FOR SELECT TO shepley_app USING (true);
--> statement-breakpoint
-- Row security is forced on the owner of the tables too, and `pnpm stop` works
-- as that owner. One who may not pass over it would delete nothing, and be told
-- of no error.
CREATE POLICY owner ON site_stop TO CURRENT_USER USING (true) WITH CHECK (true);
