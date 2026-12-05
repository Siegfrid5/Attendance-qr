ALTER TABLE "overwatch_policy" DROP CONSTRAINT "overwatch_policy_local";--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "installation_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "audience" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "authority_epoch" bigint;--> statement-breakpoint
ALTER TABLE "overwatch_policy" ADD CONSTRAINT "overwatch_policy_local" CHECK ("overwatch_policy"."mode" = 'local' AND "overwatch_policy"."management_audience" = 'local' AND "overwatch_policy"."authority_epoch" > 0);--> statement-breakpoint
-- Legacy IT tokens never acquire a newly trusted binding. Ordinary site sessions retain their deadlines.
UPDATE sessions s SET installation_id=p.installation_id,audience='site',authority_epoch=0
FROM overwatch_policy p WHERE s.role<>'IT';--> statement-breakpoint
UPDATE sessions SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE role='IT';--> statement-breakpoint
CREATE FUNCTION bind_session_authority() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE policy overwatch_policy%ROWTYPE;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.installation_id,NEW.audience,NEW.authority_epoch,NEW.actor_uid,NEW.account_uid,NEW.role)
       IS DISTINCT FROM (OLD.installation_id,OLD.audience,OLD.authority_epoch,OLD.actor_uid,OLD.account_uid,OLD.role) THEN
      RAISE EXCEPTION 'Session authority is immutable';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO STRICT policy FROM overwatch_policy WHERE singleton=1;
  IF NEW.installation_id IS NOT NULL OR NEW.audience IS NOT NULL OR NEW.authority_epoch IS NOT NULL THEN
    RAISE EXCEPTION 'Session authority is server assigned';
  END IF;
  NEW.installation_id:=policy.installation_id;
  NEW.audience:=CASE WHEN NEW.role='IT' THEN policy.management_audience ELSE 'site' END;
  NEW.authority_epoch:=CASE WHEN NEW.role='IT' THEN policy.authority_epoch ELSE 0 END;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER sessions_authority BEFORE INSERT OR UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION bind_session_authority();--> statement-breakpoint
CREATE FUNCTION protect_overwatch_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.installation_id<>OLD.installation_id OR NEW.singleton<>OLD.singleton THEN
    RAISE EXCEPTION 'Installation identity is immutable';
  END IF;
  IF NEW IS DISTINCT FROM OLD AND NEW.authority_epoch<=OLD.authority_epoch THEN
    RAISE EXCEPTION 'Policy changes must advance authority epoch';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER overwatch_policy_monotonic BEFORE UPDATE ON overwatch_policy FOR EACH ROW EXECUTE FUNCTION protect_overwatch_policy();
