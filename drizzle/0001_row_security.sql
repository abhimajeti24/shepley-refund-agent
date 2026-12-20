-- The wall between workspaces. Written by hand, so it never depends on generated output.
-- The roles come from ensureRoles in src/db/setup.ts, which runs first.
GRANT USAGE ON SCHEMA public TO shepley_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA auth TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.organization, auth.session, auth."user" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shop_products TO shepley_app;
--> statement-breakpoint
ALTER TABLE shop_products ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shop_products FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON shop_products TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shop_customers TO shepley_app;
--> statement-breakpoint
ALTER TABLE shop_customers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shop_customers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON shop_customers TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shop_orders TO shepley_app;
--> statement-breakpoint
ALTER TABLE shop_orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shop_orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON shop_orders TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shop_order_lines TO shepley_app;
--> statement-breakpoint
ALTER TABLE shop_order_lines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shop_order_lines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON shop_order_lines TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shop_shipments TO shepley_app;
--> statement-breakpoint
ALTER TABLE shop_shipments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shop_shipments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant ON shop_shipments TO shepley_app
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
