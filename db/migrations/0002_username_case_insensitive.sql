-- Resolve case-insensitive collisions explicitly; Phase 1 migration history is untouched.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM accounts GROUP BY lower(username) HAVING count(*) > 1) THEN
    RAISE EXCEPTION USING ERRCODE = '23505',
      MESSAGE = 'Case-insensitive username collision: resolve duplicate lower(username) values, including soft-deleted accounts, before retrying migrations.';
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_username_lower_unique" ON "accounts" USING btree (lower("username"));
--> statement-breakpoint
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_username_unique";
