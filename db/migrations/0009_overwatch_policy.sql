CREATE TABLE "overwatch_policy" (
	"singleton" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"installation_id" text DEFAULT gen_random_uuid()::text NOT NULL,
	"mode" text DEFAULT 'local' NOT NULL,
	"authority_epoch" bigint DEFAULT 1 NOT NULL,
	"management_audience" text DEFAULT 'local' NOT NULL,
	CONSTRAINT "overwatch_policy_installation_id_unique" UNIQUE("installation_id"),
	CONSTRAINT "overwatch_policy_singleton" CHECK ("overwatch_policy"."singleton" = 1),
	CONSTRAINT "overwatch_policy_identity" CHECK ("overwatch_policy"."installation_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
	CONSTRAINT "overwatch_policy_local" CHECK ("overwatch_policy"."mode" = 'local' AND "overwatch_policy"."management_audience" = 'local' AND "overwatch_policy"."authority_epoch" = 1)
);--> statement-breakpoint
ALTER TABLE "overwatch_policy" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "overwatch_policy_runtime_read" ON "overwatch_policy" FOR SELECT USING (current_user = 'dovetail_runtime');--> statement-breakpoint
CREATE TRIGGER "overwatch_policy_no_truncate" BEFORE TRUNCATE ON "overwatch_policy" FOR EACH STATEMENT EXECUTE FUNCTION reject_truncate();--> statement-breakpoint
-- Initializing the legacy mode is an owner migration, never a serving-runtime write.
INSERT INTO "overwatch_policy" ("singleton") VALUES (1);
