CREATE SEQUENCE "feeding_public_ids" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "feeding_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"officer_id" text NOT NULL,
	"device_id" text NOT NULL,
	"last_contact" timestamp with time zone DEFAULT now() NOT NULL,
	"pending" integer,
	"reported_at" timestamp with time zone,
	CONSTRAINT "feeding_assignment_pending" CHECK ("feeding_assignments"."pending" >= 0)
);--> statement-breakpoint
CREATE TABLE "feeding_changes" (
	"program_id" text NOT NULL,
	"revision" bigint NOT NULL,
	"payload" jsonb NOT NULL
);--> statement-breakpoint
CREATE TABLE "feeding_device_sessions" (
	"session_id" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"renewed" boolean DEFAULT false NOT NULL
);--> statement-breakpoint
CREATE TABLE "feeding_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"label" text NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "feeding_devices_token_hash_unique" UNIQUE("token_hash")
);--> statement-breakpoint
CREATE TABLE "feeding_enrollments" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"participant_id" text NOT NULL,
	"request_id" text NOT NULL,
	"request_hash" text NOT NULL
);--> statement-breakpoint
CREATE TABLE "feeding_events" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"assignment_id" text NOT NULL,
	"meal_id" text NOT NULL,
	"enrollment_id" text,
	"lookup_id" text,
	"kind" text NOT NULL,
	"parent_id" text,
	"quantity" integer,
	"repeat_acknowledged" boolean DEFAULT false NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"offset_minutes" integer NOT NULL,
	"received_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"clock_warning" boolean NOT NULL,
	"request_hash" text NOT NULL,
	"recovered_by" text,
	"recovery_reason" text,
	CONSTRAINT "feeding_event_offset" CHECK ("feeding_events"."offset_minutes" BETWEEN -840 AND 840),
	CONSTRAINT "feeding_event_shape" CHECK (("feeding_events"."kind" = 'scan' AND "feeding_events"."parent_id" IS NULL AND "feeding_events"."quantity" IS NULL) OR ("feeding_events"."kind" = 'handover' AND "feeding_events"."parent_id" IS NOT NULL AND "feeding_events"."enrollment_id" IS NOT NULL AND "feeding_events"."quantity" IS NOT NULL AND "feeding_events"."quantity" > 0))
);--> statement-breakpoint
CREATE TABLE "feeding_meals" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"service_date" date NOT NULL,
	"name" text NOT NULL
);--> statement-breakpoint
CREATE TABLE "feeding_officers" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"officer_uid" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);--> statement-breakpoint
CREATE TABLE "feeding_participants" (
	"id" text PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"name" text NOT NULL,
	"qr_payload" text NOT NULL,
	CONSTRAINT "feeding_participants_public_id_unique" UNIQUE("public_id")
);--> statement-breakpoint
CREATE TABLE "feeding_programs" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"timezone" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "feeding_program_dates" CHECK ("feeding_programs"."starts_on" <= "feeding_programs"."ends_on")
);--> statement-breakpoint
CREATE TABLE "feeding_remembered" (
	"device_id" text PRIMARY KEY NOT NULL,
	"actor_uid" text NOT NULL,
	"token_hash" text NOT NULL,
	"password_binding" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "feeding_remembered_token_hash_unique" UNIQUE("token_hash")
);--> statement-breakpoint
CREATE TABLE "feeding_reviews" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"event_id" text NOT NULL,
	"reviewer_uid" text NOT NULL,
	"decision" text NOT NULL,
	"reason" text NOT NULL,
	"quantity" integer,
	"reviewed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "feeding_review_decision" CHECK (("feeding_reviews"."decision" IN ('keep','void') AND "feeding_reviews"."quantity" IS NULL) OR ("feeding_reviews"."decision" = 'quantity' AND "feeding_reviews"."quantity" IS NOT NULL AND "feeding_reviews"."quantity" > 0))
);--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_assignment_scope" ON "feeding_assignments" USING btree ("program_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_assignment_device" ON "feeding_assignments" USING btree ("officer_id","device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_change_order" ON "feeding_changes" USING btree ("program_id","revision");--> statement-breakpoint
CREATE INDEX "feeding_sessions_device" ON "feeding_device_sessions" USING btree ("device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_enrollment_scope" ON "feeding_enrollments" USING btree ("program_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_enrollment_participant" ON "feeding_enrollments" USING btree ("program_id","participant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_enrollment_request" ON "feeding_enrollments" USING btree ("program_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_event_one_handover" ON "feeding_events" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_event_scope" ON "feeding_events" USING btree ("program_id","id");--> statement-breakpoint
CREATE INDEX "feeding_event_history" ON "feeding_events" USING btree ("program_id","enrollment_id","captured_at");--> statement-breakpoint
CREATE INDEX "feeding_event_meal_order" ON "feeding_events" USING btree ("program_id","meal_id","captured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_meal_scope" ON "feeding_meals" USING btree ("program_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_meal_name" ON "feeding_meals" USING btree ("program_id","service_date",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_officer_program" ON "feeding_officers" USING btree ("program_id","officer_uid");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_officer_scope" ON "feeding_officers" USING btree ("program_id","id");--> statement-breakpoint
CREATE INDEX "feeding_review_history" ON "feeding_reviews" USING btree ("event_id","reviewed_at");--> statement-breakpoint
ALTER TABLE "feeding_assignments" ADD CONSTRAINT "feeding_assignments_device_id_feeding_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "feeding_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_assignments" ADD CONSTRAINT "feeding_assignment_officer" FOREIGN KEY ("program_id","officer_id") REFERENCES "feeding_officers"("program_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_changes" ADD CONSTRAINT "feeding_changes_program_id_feeding_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "feeding_programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_device_sessions" ADD CONSTRAINT "feeding_device_sessions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_device_sessions" ADD CONSTRAINT "feeding_device_sessions_device_id_feeding_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "feeding_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_enrollments" ADD CONSTRAINT "feeding_enrollments_program_id_feeding_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "feeding_programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_enrollments" ADD CONSTRAINT "feeding_enrollments_participant_id_feeding_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "feeding_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_events" ADD CONSTRAINT "feeding_event_meal" FOREIGN KEY ("program_id","meal_id") REFERENCES "feeding_meals"("program_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_events" ADD CONSTRAINT "feeding_event_enrollment" FOREIGN KEY ("program_id","enrollment_id") REFERENCES "feeding_enrollments"("program_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_events" ADD CONSTRAINT "feeding_event_assignment" FOREIGN KEY ("program_id","assignment_id") REFERENCES "feeding_assignments"("program_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_events" ADD CONSTRAINT "feeding_event_parent" FOREIGN KEY ("parent_id") REFERENCES "feeding_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_events" ADD CONSTRAINT "feeding_events_recovered_by_accounts_uid_fk" FOREIGN KEY ("recovered_by") REFERENCES "accounts"("uid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_meals" ADD CONSTRAINT "feeding_meals_program_id_feeding_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "feeding_programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_officers" ADD CONSTRAINT "feeding_officers_program_id_feeding_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "feeding_programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_officers" ADD CONSTRAINT "feeding_officers_officer_uid_accounts_uid_fk" FOREIGN KEY ("officer_uid") REFERENCES "accounts"("uid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_remembered" ADD CONSTRAINT "feeding_remembered_device_id_feeding_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "feeding_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_remembered" ADD CONSTRAINT "feeding_remembered_actor_uid_accounts_uid_fk" FOREIGN KEY ("actor_uid") REFERENCES "accounts"("uid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_reviews" ADD CONSTRAINT "feeding_reviews_reviewer_uid_accounts_uid_fk" FOREIGN KEY ("reviewer_uid") REFERENCES "accounts"("uid") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_reviews" ADD CONSTRAINT "feeding_review_event" FOREIGN KEY ("program_id","event_id") REFERENCES "feeding_events"("program_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
DO $$
DECLARE relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['feeding_assignments','feeding_changes','feeding_device_sessions',
        'feeding_devices','feeding_enrollments','feeding_events','feeding_meals','feeding_officers',
        'feeding_participants','feeding_programs','feeding_remembered','feeding_reviews'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation);
        EXECUTE format('CREATE POLICY feeding_site ON %I USING (overwatch_runtime_duty() IN (''site'',''local'')) WITH CHECK (overwatch_runtime_duty() IN (''site'',''local''))', relation);
    END LOOP;
END $$;
