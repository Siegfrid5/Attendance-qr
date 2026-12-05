ALTER TABLE "logs" DROP CONSTRAINT "logs_kind";--> statement-breakpoint
ALTER TABLE "logs" DROP CONSTRAINT "logs_mandatory_kind";--> statement-breakpoint
ALTER TABLE "logs" DROP CONSTRAINT "logs_outcome";--> statement-breakpoint
ALTER TABLE "logs" ADD CONSTRAINT "logs_kind" CHECK ("logs"."event_kind" IN ('legacy','it_action','authentication','account_mutation','post_mutation','module_mutation','maintenance','guest_visit','permission_denial','read','password_failure','session_failure','application_error'));--> statement-breakpoint
ALTER TABLE "logs" ADD CONSTRAINT "logs_mandatory_kind" CHECK ("logs"."event_class" = 'mandatory' OR "logs"."event_kind" IN ('guest_visit','permission_denial','read','password_failure','session_failure','application_error'));--> statement-breakpoint
ALTER TABLE "logs" ADD CONSTRAINT "logs_outcome" CHECK ("logs"."outcome" IN ('success','denied','error'));