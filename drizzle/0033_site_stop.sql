CREATE TABLE "site_stop" (
	"one" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"stopped_at" timestamp with time zone NOT NULL,
	CONSTRAINT "site_stop_one" CHECK ("site_stop"."one")
);
