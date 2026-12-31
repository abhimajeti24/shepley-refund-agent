-- Signing in for AI apps. Written by hand.
-- Only the sign-in role, and each table only what is done with it: a signing
-- key, what a token is made for, and the word of an app are never changed. The
-- lines of `oauth_client_resource` go with their app or their resource.
GRANT SELECT, INSERT ON "auth"."jwks" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth"."oauth_client" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "auth"."oauth_resource" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT ON "auth"."oauth_client_resource" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth"."oauth_consent" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth"."oauth_refresh_token" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "auth"."oauth_access_token" TO shepley_auth;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "auth"."oauth_client_assertion" TO shepley_auth;
