-- Foundation guards: application identities cannot bypass these through ordinary SQL.
INSERT INTO uid_counter (name, value) VALUES ('account', 0), ('guest', 0), ('post', 0);
--> statement-breakpoint
CREATE FUNCTION protect_it_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.role = 'IT' THEN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Dovetail: IT seat cannot be deleted'; END IF;
    IF NEW.role <> 'IT' OR NEW.status <> 'active' OR NEW.uid <> OLD.uid THEN
      RAISE EXCEPTION 'Dovetail: IT seat cannot be demoted, deactivated, or reidentified';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
--> statement-breakpoint
CREATE TRIGGER accounts_protect_it BEFORE UPDATE OR DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION protect_it_account();
--> statement-breakpoint
CREATE FUNCTION reject_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Dovetail: protected table cannot be truncated'; END $$;
--> statement-breakpoint
CREATE TRIGGER accounts_no_truncate BEFORE TRUNCATE ON accounts FOR EACH STATEMENT EXECUTE FUNCTION reject_truncate();
--> statement-breakpoint
CREATE FUNCTION reject_log_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Dovetail: logs are append-only'; END $$;
--> statement-breakpoint
CREATE TRIGGER logs_append_only BEFORE UPDATE OR DELETE ON logs FOR EACH ROW EXECUTE FUNCTION reject_log_mutation();
--> statement-breakpoint
CREATE TRIGGER logs_no_truncate BEFORE TRUNCATE ON logs FOR EACH STATEMENT EXECUTE FUNCTION reject_truncate();
--> statement-breakpoint
CREATE FUNCTION protect_counter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Dovetail: counters cannot be deleted'; END IF;
  IF NEW.name <> OLD.name OR NEW.value <= OLD.value THEN
    RAISE EXCEPTION 'Dovetail: counters must advance monotonically';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER uid_counter_monotonic BEFORE UPDATE OR DELETE ON uid_counter FOR EACH ROW EXECUTE FUNCTION protect_counter();
--> statement-breakpoint
CREATE TRIGGER uid_counter_no_truncate BEFORE TRUNCATE ON uid_counter FOR EACH STATEMENT EXECUTE FUNCTION reject_truncate();
--> statement-breakpoint
-- RLS is a second layer. Only the separately provisioned runtime login is allowed.
-- PUBLIC receives no table grants. Owners retain privileged migration access.
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE modules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE uid_counter ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY dovetail_server ON accounts USING (current_user = 'dovetail_runtime') WITH CHECK (current_user = 'dovetail_runtime');
--> statement-breakpoint
CREATE POLICY dovetail_server ON posts USING (current_user = 'dovetail_runtime') WITH CHECK (current_user = 'dovetail_runtime');
--> statement-breakpoint
CREATE POLICY dovetail_server ON versions USING (current_user = 'dovetail_runtime') WITH CHECK (current_user = 'dovetail_runtime');
--> statement-breakpoint
CREATE POLICY dovetail_server ON modules USING (current_user = 'dovetail_runtime') WITH CHECK (current_user = 'dovetail_runtime');
--> statement-breakpoint
CREATE POLICY dovetail_server ON logs USING (current_user = 'dovetail_runtime') WITH CHECK (current_user = 'dovetail_runtime');
--> statement-breakpoint
CREATE POLICY dovetail_server ON uid_counter USING (current_user = 'dovetail_runtime') WITH CHECK (current_user = 'dovetail_runtime');
--> statement-breakpoint
CREATE POLICY dovetail_server ON sessions USING (current_user = 'dovetail_runtime') WITH CHECK (current_user = 'dovetail_runtime');
--> statement-breakpoint
REVOKE ALL ON accounts, posts, versions, modules, logs, uid_counter, sessions FROM PUBLIC;
