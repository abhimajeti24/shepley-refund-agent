-- What Razorpay says about a workspace's plan. Written by hand.
-- Only the sign-in role: a knock names the subscription and no workspace. Which
-- workspace it belongs to and where it is paid never change, and none is
-- deleted: it goes when its workspace does.
GRANT SELECT, INSERT ON "auth"."subscription" TO shepley_auth;
--> statement-breakpoint
GRANT UPDATE (status, current_end, cancel_asked_at, cancel_known_at, checked_at) ON "auth"."subscription" TO shepley_auth;
