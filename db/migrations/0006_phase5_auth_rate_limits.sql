CREATE TABLE "rate_windows" (
	"key_hash" text NOT NULL,
	"window_start" bigint NOT NULL,
	"window_seconds" integer NOT NULL,
	"hits" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rate_windows_positive" CHECK ("rate_windows"."hits">0 AND "rate_windows"."window_seconds">0)
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "last_totp_step" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "rate_windows_key_window" ON "rate_windows" USING btree ("key_hash","window_start");--> statement-breakpoint
CREATE INDEX "rate_windows_expiry" ON "rate_windows" USING btree ("expires_at");
--> statement-breakpoint
ALTER TABLE rate_windows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY dovetail_server ON rate_windows FOR ALL USING (current_user='dovetail_runtime') WITH CHECK (current_user='dovetail_runtime');
