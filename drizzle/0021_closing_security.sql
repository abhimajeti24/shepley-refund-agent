-- What is left to do after a deletion. Written by hand.
-- Only the sign-in role: it is written in the transaction that deletes the
-- workspace, and that one is on the sign-in tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth"."closing" TO shepley_auth;
