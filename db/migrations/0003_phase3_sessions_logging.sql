ALTER TABLE "logs" ADD COLUMN "event_class" text DEFAULT 'mandatory' NOT NULL;--> statement-breakpoint
ALTER TABLE "logs" ADD COLUMN "event_kind" text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
CREATE INDEX "logs_retention" ON "logs" USING btree ("event_class","event_kind","timestamp");--> statement-breakpoint
CREATE INDEX "sessions_guest_expiry" ON "sessions" USING btree ("idle_expires_at","absolute_expires_at") WHERE "sessions"."account_uid" IS NULL;--> statement-breakpoint
ALTER TABLE "logs" ADD CONSTRAINT "logs_class" CHECK ("logs"."event_class" IN ('mandatory','limitable'));--> statement-breakpoint
ALTER TABLE "logs" ADD CONSTRAINT "logs_kind" CHECK ("logs"."event_kind" IN ('legacy','it_action','authentication','account_mutation','post_mutation','maintenance','guest_visit','permission_denial','read','password_failure','session_failure'));--> statement-breakpoint
ALTER TABLE "logs" ADD CONSTRAINT "logs_mandatory_kind" CHECK ("logs"."event_class" = 'mandatory' OR "logs"."event_kind" IN ('guest_visit','permission_denial','read','password_failure','session_failure'));