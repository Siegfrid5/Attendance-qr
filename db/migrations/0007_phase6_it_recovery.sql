ALTER TABLE "accounts" ADD COLUMN "it_credential_generation" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "it_credential_binding" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_it_generation" CHECK ("accounts"."it_credential_generation" > 0 AND "accounts"."it_credential_generation" <= 9007199254740991);--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_it_binding" CHECK ("accounts"."it_credential_binding" IS NULL OR "accounts"."it_credential_binding" ~ '^[0-9a-f]{64}$');