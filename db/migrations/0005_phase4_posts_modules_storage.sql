CREATE TABLE "storage_objects" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_uid" text NOT NULL,
	"module" text NOT NULL,
	"intent" text NOT NULL,
	"target_uid" text,
	"expected_revision" text,
	"data_type" text NOT NULL,
	"visibility" text NOT NULL,
	"staging_key" text,
	"final_key" text NOT NULL,
	"state" text NOT NULL,
	"ceiling" bigint,
	"charged_bytes" bigint,
	"actual_bytes" bigint,
	"mime_type" text,
	"sha256" text,
	"stage_present" integer DEFAULT 1 NOT NULL,
	"final_present" integer DEFAULT 1 NOT NULL,
	"capability_expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"lease_token" text,
	"attached_post" text,
	"error" text,
	CONSTRAINT "storage_objects_staging_key_unique" UNIQUE("staging_key"),
	CONSTRAINT "storage_objects_final_key_unique" UNIQUE("final_key"),
	CONSTRAINT "storage_objects_state" CHECK ("storage_objects"."state" IN ('pending','checking','verified','attached','delete_pending','deleted','unreconciled')),
	CONSTRAINT "storage_objects_charge" CHECK ("storage_objects"."charged_bytes" IS NULL OR "storage_objects"."charged_bytes" >= 0),
	CONSTRAINT "storage_objects_size" CHECK ("storage_objects"."ceiling" IS NULL OR "storage_objects"."ceiling" > 0),
	CONSTRAINT "storage_objects_presence" CHECK ("storage_objects"."stage_present" IN (0,1) AND "storage_objects"."final_present" IN (0,1))
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "revision" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "storage_key" text;--> statement-breakpoint
CREATE INDEX "storage_objects_cleanup" ON "storage_objects" USING btree ("state","capability_expires_at");--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_revision" CHECK ("posts"."revision" > 0);--> statement-breakpoint
ALTER TABLE storage_objects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY dovetail_server ON storage_objects FOR ALL USING (current_user='dovetail_runtime') WITH CHECK (current_user='dovetail_runtime');
--> statement-breakpoint
UPDATE versions SET storage_key=COALESCE(snapshot->>'storageKey',snapshot->>'storage_key');
--> statement-breakpoint
-- Legacy references must be inspected through the host before new quota-enabled reservations.
INSERT INTO storage_objects(id,actor_uid,module,intent,data_type,visibility,final_key,state,stage_present,final_present,capability_expires_at)
SELECT 'legacy:'||key,min(actor),min(module),'legacy','office-file','owner',key,'unreconciled',0,1,now()
FROM (
 SELECT storage_key AS key,creator_uid AS actor,module FROM posts WHERE storage_key IS NOT NULL
 UNION ALL
 SELECT v.storage_key,p.creator_uid,p.module FROM versions v JOIN posts p ON p.uid=v.post_uid WHERE v.storage_key IS NOT NULL
) references_to_keep GROUP BY key;
