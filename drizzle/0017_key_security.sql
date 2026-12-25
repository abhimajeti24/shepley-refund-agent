-- Keys for a shop's own system. Written by hand.
-- Only the sign-in role: a key is looked up before the workspace is known. A
-- key is revoked, never deleted: it goes when its shop does.
-- The new columns of cases need no grant: 0005 gives the whole table.
GRANT SELECT, INSERT, UPDATE ON "auth"."api_key" TO shepley_auth;
