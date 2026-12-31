-- Who worked in the workspace of a store and is gone. Written by hand.
-- Only the sign-in role: it is written in the transaction that deletes the
-- account. Nothing about it ever changes, and it is deleted with the workspace.
GRANT SELECT, INSERT ON "auth"."former" TO shepley_auth;
