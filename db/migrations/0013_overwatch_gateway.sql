-- Match owner cutover lock order before changing session authority.
SELECT pg_advisory_xact_lock(hashtext(current_schema()),hashtext('dovetail account mutations'));--> statement-breakpoint
SELECT pg_advisory_xact_lock(hashtext(current_schema()),hashtext('dovetail IT authority'));--> statement-breakpoint
ALTER TABLE "overwatch_policy" ADD COLUMN "gateway_profile" text;--> statement-breakpoint
-- Existing wireless installations keep their independent gateway; never infer a downgrade.
UPDATE overwatch_policy SET gateway_profile='cloudflare',authority_epoch=authority_epoch+1 WHERE mode='wireless';--> statement-breakpoint
UPDATE sessions SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE role='IT' AND EXISTS(SELECT 1 FROM overwatch_policy WHERE mode='wireless');--> statement-breakpoint
ALTER TABLE "overwatch_policy" ADD CONSTRAINT "overwatch_policy_gateway" CHECK (("overwatch_policy"."mode" IN ('local','headless') AND "overwatch_policy"."gateway_profile" IS NULL) OR ("overwatch_policy"."mode" = 'wireless' AND "overwatch_policy"."gateway_profile" IS NOT NULL AND "overwatch_policy"."gateway_profile" IN ('direct','cloudflare')));--> statement-breakpoint
CREATE OR REPLACE FUNCTION bind_session_authority() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE policy overwatch_policy%ROWTYPE; duty text; actual_role text;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.installation_id,NEW.audience,NEW.authority_epoch,NEW.actor_uid,NEW.account_uid,NEW.role,NEW.operator_ref)
       IS DISTINCT FROM (OLD.installation_id,OLD.audience,OLD.authority_epoch,OLD.actor_uid,OLD.account_uid,OLD.role,OLD.operator_ref) THEN
      RAISE EXCEPTION 'Session authority is immutable';
    END IF;
    RETURN NEW;
  END IF;
  duty:=overwatch_runtime_duty();
  SELECT * INTO STRICT policy FROM overwatch_policy WHERE singleton=1;
  IF NEW.role='IT' AND (policy.mode='headless' OR duty NOT IN ('owner','local','head')) THEN
    RAISE EXCEPTION 'IT authority disabled for this runtime';
  END IF;
  IF NEW.role<>'IT' AND duty='head' THEN RAISE EXCEPTION 'Private head issues IT sessions only'; END IF;
  IF NEW.account_uid IS NOT NULL THEN
    SELECT role INTO actual_role FROM accounts WHERE uid=NEW.account_uid AND uid=NEW.actor_uid AND status='active';
    IF actual_role IS DISTINCT FROM NEW.role THEN RAISE EXCEPTION 'Session account binding differs'; END IF;
  ELSIF NEW.role<>'view-only' THEN RAISE EXCEPTION 'Invalid guest role';
  END IF;
  IF NEW.installation_id IS NOT NULL OR NEW.audience IS NOT NULL OR NEW.authority_epoch IS NOT NULL THEN
    RAISE EXCEPTION 'Session authority is server assigned';
  END IF;
  IF duty='head' AND policy.gateway_profile='cloudflare' AND (NEW.operator_ref IS NULL OR NEW.operator_ref !~ '^[a-f0-9]{64}$') THEN
    RAISE EXCEPTION 'Private operator identity required';
  END IF;
  IF (duty IN ('local','site') OR (duty='head' AND policy.gateway_profile='direct')) AND NEW.operator_ref IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected private operator';
  END IF;
  NEW.installation_id:=policy.installation_id;
  NEW.audience:=CASE WHEN NEW.role='IT' THEN policy.management_audience ELSE 'site' END;
  NEW.authority_epoch:=CASE WHEN NEW.role='IT' THEN policy.authority_epoch ELSE 0 END;
  RETURN NEW;
END $$;--> statement-breakpoint
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION %I.bind_session_authority() SET search_path TO %I,pg_catalog,pg_temp',current_schema(),current_schema());
END $$;
