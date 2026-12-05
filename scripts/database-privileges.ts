// Catalog checks discover objects independently of the repair inventory.
import type { SqlExecutor } from '../core/lib/db.ts';
import { ConfigurationError } from '../core/errors/index.ts';
const recipients = `SELECT 0::oid AS oid, 'PUBLIC'::text AS role, false AS superuser
  UNION ALL SELECT oid,rolname::text,rolsuper FROM pg_roles
  WHERE rolname IN ('anon','authenticated','service_role')`;
export const catalogObjectsSql = `SELECT c.oid,'relation'::text AS class,
  CASE WHEN c.relkind='S' THEN 'sequences' WHEN c.relkind IN ('v','m') THEN 'views' ELSE 'tables' END AS kind,
  c.relname::text AS name,format('%I.%I',n.nspname,c.relname) AS identity,c.relowner AS owner,
  COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END::"char",c.relowner)) AS acl
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname=$1 AND c.relkind IN ('r','p','f','v','m','S')
  UNION ALL SELECT p.oid,'routine',CASE WHEN p.prokind='p' THEN 'procedures' ELSE 'functions' END,
  format('%I(%s)',p.proname,oidvectortypes(p.proargtypes)),
  format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes)),p.proowner,
  COALESCE(p.proacl,acldefault('f',p.proowner))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1`;
export const catalogPrivilegesSql = `WITH objects AS (${catalogObjectsSql}),recipients AS (${recipients}),
  grants AS (
    SELECT o.identity,NULL::text AS column_name,a.grantee,a.privilege_type,a.is_grantable
    FROM objects o CROSS JOIN LATERAL aclexplode(o.acl) a
    UNION ALL
    SELECT o.identity,att.attname::text,a.grantee,a.privilege_type,a.is_grantable
    FROM objects o JOIN pg_attribute att ON o.class='relation' AND att.attrelid=o.oid
    CROSS JOIN LATERAL aclexplode(att.attacl) a WHERE att.attnum>0 AND NOT att.attisdropped
  )
  SELECT g.identity,g.column_name,r.role,g.privilege_type,g.is_grantable,
  CASE WHEN g.grantee=0 THEN 'PUBLIC' WHEN g.grantee=r.oid THEN 'direct' WHEN r.oid=0 THEN 'PUBLIC' WHEN pg_has_role(r.oid,g.grantee,'USAGE') THEN 'inherited' ELSE 'SET ROLE' END AS source
  FROM grants g CROSS JOIN recipients r
  WHERE CASE WHEN g.grantee=0 THEN true WHEN r.oid=0 THEN false
    ELSE r.superuser OR pg_has_role(r.oid,g.grantee,'USAGE') OR pg_has_role(r.oid,g.grantee,'SET') END
  ORDER BY g.identity,g.column_name,r.role,g.privilege_type`;
export const defaultPrivilegesSql = `WITH recipients AS (${recipients}),
  kinds(type,base_type) AS (VALUES ('r'::"char",'r'::"char"),('S'::"char",'s'::"char"),('f'::"char",'f'::"char")),
  defaults AS (
    SELECT k.type,'global' AS scope,COALESCE(d.defaclacl,acldefault(k.base_type,current_user::regrole::oid)) AS acl
    FROM kinds k LEFT JOIN pg_default_acl d ON d.defaclrole=current_user::regrole::oid AND d.defaclnamespace=0 AND d.defaclobjtype=k.type
    UNION ALL SELECT d.defaclobjtype,'schema',d.defaclacl FROM pg_default_acl d
    WHERE d.defaclrole=current_user::regrole::oid AND d.defaclnamespace=current_schema()::regnamespace AND d.defaclobjtype IN ('r','S','f')
  )
  SELECT d.type::text AS object_type,d.scope,r.role,a.privilege_type,a.is_grantable
  FROM defaults d CROSS JOIN LATERAL aclexplode(d.acl) a CROSS JOIN recipients r
  WHERE CASE WHEN a.grantee=0 THEN true WHEN r.oid=0 THEN false
    ELSE r.superuser OR pg_has_role(r.oid,a.grantee,'USAGE') OR pg_has_role(r.oid,a.grantee,'SET') END
  ORDER BY object_type,scope,r.role,a.privilege_type`;
export interface PrivilegeExposure { identity: string; column_name: string | null; role: string; privilege_type: string; is_grantable: boolean; source: string; }
export interface CatalogObject { oid: number; class: string; kind: string; name: string; identity: string; owner: number; acl: unknown; }
export interface DefaultExposure { object_type: string; scope: string; role: string; privilege_type: string; is_grantable: boolean; }
export async function assertPrivateDefaults(tx: SqlExecutor) {
  const rows=await tx.execute<DefaultExposure>(defaultPrivilegesSql);
  if(rows.length)throw new ConfigurationError('Unsafe migration-owner defaults: '+rows.map(row=>row.scope+' '+row.object_type+' '+row.role+' '+row.privilege_type).join(', ')+'. Reapply the approved 0004 default policy as this creating owner before migrating.');
}
export async function assertPrivateSchema(tx: SqlExecutor, schema: string) {
  const unsupported=await tx.execute<{name: string}>(`SELECT t.typname AS name FROM pg_type t
    JOIN pg_namespace n ON n.oid=t.typnamespace LEFT JOIN pg_class c ON c.oid=t.typrelid
    WHERE n.nspname=$1 AND (t.typtype IN ('e','d','r','m') OR (t.typtype='c' AND c.relkind='c'))`,[schema]);
  if(unsupported.length)throw new ConfigurationError('Unsupported independently grantable object class: '+unsupported.map(row=>row.name).join(', ')+'. Extend the privilege audit before adding these types.');
  const rows=await tx.execute<PrivilegeExposure>(catalogPrivilegesSql,[schema]);
  if(rows.length)throw new ConfigurationError('Forbidden database privileges: '+rows.map(row=>row.identity+(row.column_name?' column '+row.column_name:'')+' '+row.role+' '+row.privilege_type+(row.is_grantable?' WITH GRANT OPTION':'')+' ('+row.source+')').join(', '));
}
export async function assertInventory(tx: SqlExecutor,schema: string,inventory: Readonly<Record<string, readonly string[]>>) {
  const actual=await tx.execute<CatalogObject>(catalogObjectsSql,[schema]);
  const expected=new Set(Object.entries(inventory).flatMap(([kind,names])=>names.map(name=>kind+':'+((kind==='functions'||kind==='procedures')&&!name.includes('(')?name+'()':name))));
  const observed=new Set(actual.map(row=>row.kind+':'+row.name));
  const unknown=[...observed].filter(name=>!expected.has(name));const missing=[...expected].filter(name=>!observed.has(name));
  if(unknown.length||missing.length)throw new ConfigurationError('Dovetail inventory mismatch; unexpected: '+unknown.join(', ')+'; missing: '+missing.join(', '));
}
