ALTER TABLE "overwatch_policy" DROP CONSTRAINT "overwatch_policy_placement";--> statement-breakpoint
ALTER TABLE "storage_objects" ADD COLUMN "it_installation_id" text;--> statement-breakpoint
ALTER TABLE "storage_objects" ADD COLUMN "it_audience" text;--> statement-breakpoint
ALTER TABLE "storage_objects" ADD COLUMN "it_authority_epoch" bigint;--> statement-breakpoint
ALTER TABLE "storage_objects" ADD COLUMN "it_session_id" text;--> statement-breakpoint
ALTER TABLE "overwatch_policy" ADD CONSTRAINT "overwatch_policy_placement" CHECK ("overwatch_policy"."authority_epoch" > 0 AND "overwatch_policy"."site_role" ~ '^dovetail_[a-z0-9_]{1,54}$' AND
    (("overwatch_policy"."mode" = 'local' AND "overwatch_policy"."management_audience" IS NOT NULL AND "overwatch_policy"."management_audience" = 'local' AND "overwatch_policy"."head_role" IS NULL) OR
     ("overwatch_policy"."mode" = 'headless' AND "overwatch_policy"."management_audience" IS NULL AND "overwatch_policy"."head_role" IS NULL) OR
     ("overwatch_policy"."mode" = 'wireless' AND "overwatch_policy"."management_audience" IS NOT NULL AND "overwatch_policy"."head_role" IS NOT NULL AND "overwatch_policy"."management_audience" ~ '^[0-9a-f-]{36}$' AND "overwatch_policy"."head_role" ~ '^dovetail_[a-z0-9_]{1,54}$' AND "overwatch_policy"."head_role" <> "overwatch_policy"."site_role")));