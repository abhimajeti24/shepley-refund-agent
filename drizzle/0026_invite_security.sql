-- Who may get a sign-in link without an account. Written by hand.
-- Only the sign-in role. Someone is invited or not, so nothing is ever changed.
GRANT SELECT, INSERT, DELETE ON "auth"."invite" TO shepley_auth;
