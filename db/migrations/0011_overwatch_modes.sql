ALTER TABLE "overwatch_policy" DROP CONSTRAINT "overwatch_policy_local";--> statement-breakpoint
ALTER TABLE "overwatch_policy" ALTER COLUMN "management_audience" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "logs" ADD COLUMN "source_role" text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "logs" ADD COLUMN "operator_ref" text;--> statement-breakpoint
ALTER TABLE "overwatch_policy" ADD COLUMN "site_role" text DEFAULT 'dovetail_runtime' NOT NULL;--> statement-breakpoint
ALTER TABLE "overwatch_policy" ADD COLUMN "head_role" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "operator_ref" text;--> statement-breakpoint
ALTER TABLE "overwatch_policy" ADD CONSTRAINT "overwatch_policy_placement" CHECK ("overwatch_policy"."authority_epoch" > 0 AND "overwatch_policy"."site_role" ~ '^dovetail_[a-z0-9_]{1,54}$' AND
    (("overwatch_policy"."mode" = 'local' AND "overwatch_policy"."management_audience" IS NOT NULL AND "overwatch_policy"."management_audience" = 'local' AND "overwatch_policy"."head_role" IS NULL) OR
     ("overwatch_policy"."mode" = 'headless' AND "overwatch_policy"."management_audience" IS NULL AND "overwatch_policy"."head_role" IS NULL) OR
     ("overwatch_policy"."mode" = 'wireless' AND "overwatch_policy"."management_audience" IS NOT NULL AND "overwatch_policy"."head_role" IS NOT NULL AND "overwatch_policy"."management_audience" ~ '^[0-9a-f-]{36}$' AND "overwatch_policy"."head_role" ~ '^dovetail_[a-z0-9_]{1,54}$' AND "overwatch_policy"."head_role" <> "overwatch_policy"."site_role")));
--> statement-breakpoint
ALTER POLICY overwatch_policy_runtime_read ON overwatch_policy USING (true);--> statement-breakpoint
CREATE FUNCTION overwatch_runtime_duty() RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE policy overwatch_policy%ROWTYPE;
BEGIN
  IF current_user=pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='overwatch_policy'::regclass)) THEN RETURN 'owner'; END IF;
  SELECT * INTO STRICT policy FROM overwatch_policy WHERE singleton=1;
  IF current_user=policy.head_role OR (policy.mode='local' AND current_user=policy.site_role) THEN
    PERFORM pg_advisory_xact_lock_shared(hashtext(current_schema()),hashtext('dovetail IT authority'));
    -- A fresh command snapshot after waiting observes a committed cutover, including direct SQL callers.
    SELECT * INTO STRICT policy FROM overwatch_policy WHERE singleton=1;
  END IF;
  IF current_user=policy.site_role THEN RETURN CASE WHEN policy.mode='local' THEN 'local' ELSE 'site' END; END IF;
  IF policy.mode='wireless' AND current_user=policy.head_role THEN RETURN 'head'; END IF;
  RETURN 'disabled';
END $$;--> statement-breakpoint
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
  SELECT * INTO STRICT policy FROM overwatch_policy WHERE singleton=1;
  duty:=overwatch_runtime_duty();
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
  IF duty='head' AND (NEW.operator_ref IS NULL OR NEW.operator_ref !~ '^[a-f0-9]{64}$') THEN
    RAISE EXCEPTION 'Private operator identity required';
  END IF;
  IF duty IN ('local','site') AND NEW.operator_ref IS NOT NULL THEN RAISE EXCEPTION 'Unexpected private operator'; END IF;
  NEW.installation_id:=policy.installation_id;
  NEW.audience:=CASE WHEN NEW.role='IT' THEN policy.management_audience ELSE 'site' END;
  NEW.authority_epoch:=CASE WHEN NEW.role='IT' THEN policy.authority_epoch ELSE 0 END;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE FUNCTION stamp_audit_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.source_role:=current_user;
  IF NEW.operator_ref IS NOT NULL AND NEW.operator_ref !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid operator reference'; END IF;
  IF overwatch_runtime_duty()='site' AND NEW.event_kind='it_action' THEN RAISE EXCEPTION 'Public runtime cannot write private IT audits'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER logs_source BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION stamp_audit_source();--> statement-breakpoint
DO $$
DECLARE schema_name text:=current_schema(); table_name text; read_rule text; write_rule text;
BEGIN
  -- Explicit pg_temp last prevents a runtime-created temporary relation from shadowing policy state.
  FOREACH table_name IN ARRAY ARRAY['bind_session_authority','protect_overwatch_policy','overwatch_runtime_duty','stamp_audit_source'] LOOP
    EXECUTE format('ALTER FUNCTION %I.%I() SET search_path TO %I,pg_catalog,pg_temp',schema_name,table_name,schema_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['accounts','sessions','logs','posts','versions','modules','storage_objects','rate_windows','uid_counter'] LOOP
    IF table_name='accounts' THEN
      read_rule:=format('(%I.overwatch_runtime_duty() IN (''local'',''head'') OR (%I.overwatch_runtime_duty()=''site'' AND role<>''IT''))',schema_name,schema_name);
    ELSIF table_name='sessions' THEN
      read_rule:=format('(%I.overwatch_runtime_duty()=''local'' OR (%I.overwatch_runtime_duty()=''site'' AND role<>''IT'') OR (%I.overwatch_runtime_duty()=''head'' AND role=''IT''))',schema_name,schema_name,schema_name);
    ELSIF table_name='logs' THEN
      read_rule:=format('(%I.overwatch_runtime_duty() IN (''local'',''head'') OR (%I.overwatch_runtime_duty()=''site'' AND source_role=current_user AND event_kind<>''it_action''))',schema_name,schema_name);
    ELSE
      read_rule:=format('%I.overwatch_runtime_duty() IN (''local'',''site'',''head'')',schema_name);
    END IF;
    write_rule:=read_rule;
    EXECUTE format('DROP POLICY dovetail_server ON %I.%I',schema_name,table_name);
    EXECUTE format('CREATE POLICY dovetail_server ON %I.%I USING (%s) WITH CHECK (%s)',schema_name,table_name,read_rule,write_rule);
  END LOOP;
END $$;

