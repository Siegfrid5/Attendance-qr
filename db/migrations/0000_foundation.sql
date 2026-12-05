-- Generated Phase 1 schema; schema-relative FKs allow isolated test schemas.
-- Add a new migration rather than editing deployed history.
CREATE TABLE "accounts" (
	"uid" text PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" text NOT NULL,
	"subset" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"last_login_at" timestamp with time zone,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	CONSTRAINT "accounts_username_unique" UNIQUE("username"),
	CONSTRAINT "accounts_role" CHECK ("accounts"."role" IN ('IT', 'admin', 'member', 'view-only')),
	CONSTRAINT "accounts_status" CHECK ("accounts"."status" IN ('active','suspended','deleted')),
	CONSTRAINT "accounts_it_active" CHECK ("accounts"."role" <> 'IT' OR "accounts"."status" = 'active'),
	CONSTRAINT "accounts_creator" CHECK ("accounts"."created_by" IS NOT NULL OR "accounts"."role" = 'IT'),
	CONSTRAINT "accounts_argon2id" CHECK ("accounts"."password_hash" LIKE '$argon2id$%'),
	CONSTRAINT "accounts_failed_attempts" CHECK ("accounts"."failed_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_uid" text,
	"action" text NOT NULL,
	"module" text,
	"target_uid" text,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"session_id" text,
	"ip" text,
	CONSTRAINT "logs_outcome" CHECK ("logs"."outcome" IN ('success','denied'))
);
--> statement-breakpoint
CREATE TABLE "modules" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"route" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "modules_route_unique" UNIQUE("route")
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"uid" text PRIMARY KEY NOT NULL,
	"creator_uid" text NOT NULL,
	"module" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"data" jsonb,
	"storage_key" text,
	"data_type" text NOT NULL,
	"mime_type" text,
	"visibility" text DEFAULT 'module' NOT NULL,
	CONSTRAINT "posts_visibility" CHECK ("posts"."visibility" IN ('owner','members','module')),
	CONSTRAINT "posts_data_type" CHECK ("posts"."data_type" IN ('integer','string','image','pdf','office-file')),
	CONSTRAINT "posts_payload" CHECK (("posts"."data_type" IN ('integer','string') AND "posts"."data" IS NOT NULL AND "posts"."storage_key" IS NULL) OR ("posts"."data_type" IN ('image','pdf','office-file') AND "posts"."data" IS NULL AND "posts"."storage_key" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"actor_uid" text NOT NULL,
	"account_uid" text,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "sessions_role" CHECK ("sessions"."role" IN ('IT', 'admin', 'member', 'view-only')),
	CONSTRAINT "sessions_expiry" CHECK ("sessions"."idle_expires_at" <= "sessions"."absolute_expires_at")
);
--> statement-breakpoint
CREATE TABLE "uid_counter" (
	"name" text PRIMARY KEY NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "uid_counter_value" CHECK ("uid_counter"."value" >= 0),
	CONSTRAINT "uid_counter_name" CHECK ("uid_counter"."name" IN ('account','guest','post'))
);
--> statement-breakpoint
CREATE TABLE "versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"post_uid" text NOT NULL,
	"actor_uid" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_created_by_accounts_uid_fk" FOREIGN KEY ("created_by") REFERENCES "accounts"("uid") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_creator_uid_accounts_uid_fk" FOREIGN KEY ("creator_uid") REFERENCES "accounts"("uid") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_module_modules_id_fk" FOREIGN KEY ("module") REFERENCES "modules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_account_uid_accounts_uid_fk" FOREIGN KEY ("account_uid") REFERENCES "accounts"("uid") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "versions" ADD CONSTRAINT "versions_post_uid_posts_uid_fk" FOREIGN KEY ("post_uid") REFERENCES "posts"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_one_it" ON "accounts" USING btree ("role") WHERE "accounts"."role" = 'IT';--> statement-breakpoint
CREATE INDEX "logs_timestamp" ON "logs" USING btree ("timestamp");--> statement-breakpoint
CREATE INDEX "posts_module" ON "posts" USING btree ("module");--> statement-breakpoint
CREATE INDEX "posts_creator" ON "posts" USING btree ("creator_uid");--> statement-breakpoint
CREATE INDEX "sessions_account" ON "sessions" USING btree ("account_uid");--> statement-breakpoint
CREATE INDEX "versions_post" ON "versions" USING btree ("post_uid");
