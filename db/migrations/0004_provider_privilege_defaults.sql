-- Only the creating owner's defaults are changed. Existing objects are repaired by the runner.
-- A schema-scoped revoke cannot remove global grants; reject unapproved global exposure.
DO $$
DECLARE owner_oid oid := current_user::regrole; schema_name text := current_schema();
        role_name text; recipient text; object_kind text; exposure text;
BEGIN
  SELECT string_agg(format('%s default to %s: %s', d.defaclobjtype,
    CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), ', ')
  INTO exposure
  FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  WHERE d.defaclrole=owner_oid AND d.defaclnamespace=0 AND d.defaclobjtype IN ('r','S','f')
    AND NOT (d.defaclobjtype='f' AND a.grantee=0 AND a.privilege_type='EXECUTE')
    AND (a.grantee=0 OR EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role')
      AND CASE WHEN a.grantee=0 THEN true ELSE pg_has_role(r.oid,a.grantee,'USAGE') OR pg_has_role(r.oid,a.grantee,'SET') END));
  IF exposure IS NOT NULL THEN
    RAISE EXCEPTION 'Dovetail: unsafe global defaults for migration owner %: %. Review/revoke these explicitly before migrating; schema-scoped revokes cannot remove them.', current_user, exposure;
  END IF;
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON ROUTINES FROM PUBLIC', current_user);
  FOREACH role_name IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role'] LOOP
    IF role_name='PUBLIC' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      recipient := CASE WHEN role_name='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(role_name) END;
      FOREACH object_kind IN ARRAY ARRAY['TABLES','SEQUENCES','ROUTINES'] LOOP
        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON %s FROM %s',current_user,schema_name,object_kind,recipient);
      END LOOP;
    END IF;
  END LOOP;
END $$;
