CREATE TABLE "feeding_foods" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "feeding_events" DROP CONSTRAINT "feeding_event_shape";--> statement-breakpoint
ALTER TABLE "feeding_reviews" DROP CONSTRAINT "feeding_review_decision";--> statement-breakpoint
ALTER TABLE "feeding_events" ADD COLUMN "foods" jsonb;--> statement-breakpoint
ALTER TABLE "feeding_reviews" ADD COLUMN "line_index" integer;--> statement-breakpoint
ALTER TABLE "feeding_reviews" ADD COLUMN "food_id" text;--> statement-breakpoint
ALTER TABLE "feeding_foods" ADD CONSTRAINT "feeding_foods_program_id_feeding_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "feeding_programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_food_scope" ON "feeding_foods" USING btree ("program_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "feeding_food_name" ON "feeding_foods" USING btree ("program_id",lower("name"),"unit");--> statement-breakpoint
ALTER TABLE "feeding_reviews" ADD CONSTRAINT "feeding_review_food" FOREIGN KEY ("program_id","food_id") REFERENCES "feeding_foods"("program_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feeding_events" ADD CONSTRAINT "feeding_event_shape" CHECK (("feeding_events"."kind" = 'scan' AND "feeding_events"."parent_id" IS NULL AND "feeding_events"."quantity" IS NULL AND "feeding_events"."foods" IS NULL) OR ("feeding_events"."kind" = 'handover' AND "feeding_events"."parent_id" IS NOT NULL AND "feeding_events"."enrollment_id" IS NOT NULL AND (("feeding_events"."quantity" IS NOT NULL AND "feeding_events"."quantity" > 0 AND "feeding_events"."foods" IS NULL) OR ("feeding_events"."quantity" IS NULL AND CASE WHEN jsonb_typeof("feeding_events"."foods") = 'array' THEN jsonb_array_length("feeding_events"."foods") BETWEEN 1 AND 12 ELSE false END))));--> statement-breakpoint
ALTER TABLE "feeding_reviews" ADD CONSTRAINT "feeding_review_line" CHECK ("feeding_reviews"."line_index" BETWEEN 0 AND 11);--> statement-breakpoint
ALTER TABLE "feeding_reviews" ADD CONSTRAINT "feeding_review_decision" CHECK (("feeding_reviews"."decision" IN ('keep','void') AND "feeding_reviews"."quantity" IS NULL AND "feeding_reviews"."line_index" IS NULL AND "feeding_reviews"."food_id" IS NULL) OR ("feeding_reviews"."decision" = 'quantity' AND "feeding_reviews"."quantity" IS NOT NULL AND "feeding_reviews"."quantity" > 0 AND "feeding_reviews"."food_id" IS NULL) OR ("feeding_reviews"."decision" = 'match' AND "feeding_reviews"."quantity" IS NULL AND "feeding_reviews"."line_index" IS NOT NULL AND "feeding_reviews"."food_id" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "feeding_foods" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY feeding_site ON "feeding_foods"
    USING (overwatch_runtime_duty() IN ('site','local'))
    WITH CHECK (overwatch_runtime_duty() IN ('site','local'));
