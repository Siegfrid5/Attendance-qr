import { test, expect } from 'bun:test';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { readOverwatchPolicy } from '../../core/auth/overwatch-policy.ts';
import { provisionHead, changeOverwatchMode, bootstrapHeadlessAdmin } from '../../scripts/overwatch-mode.ts';
import { phase5Config, secret } from '../helpers/phase5.ts';
import { readMigrationFiles } from '../../core/lib/db.ts';
import { migrationsFolder } from '../../scripts/migrate.ts';

test('owner modes: head provisioning rejects unsafe grants and bootstrap is previewed, atomic and headless', async function ownerModes(): Promise<void> {
  const database = await createEmbeddedAdapter({ schema: 'dovetail_owner_modes' });
  try {
    await applyMigrations(database);
    const policy = await readOverwatchPolicy(database), config = phase5Config();
    const headRole = 'dovetail_test_private_head';
    expect(await provisionHead(database, headRole, 'Disposable head password for contract!')).toEqual({ role: headRole, created: true });
    await expect(provisionHead(database, headRole, 'Disposable head password for contract!')).rejects.toThrow();
    const intent = { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'wireless', headRole, audience: crypto.randomUUID(), gatewayProfile: 'cloudflare' } as const;
    await database.execute('GRANT CREATE ON SCHEMA dovetail_owner_modes TO ' + headRole);
    await expect(changeOverwatchMode(database, config, secret, intent)).rejects.toThrow('Unsafe existing runtime privileges');
    await database.execute('REVOKE CREATE ON SCHEMA dovetail_owner_modes FROM ' + headRole);
    const valid = await changeOverwatchMode(database, config, secret, intent);
    expect(valid.apply).toBe(false);
    const headless = { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'headless' } as const;
    const preview = await changeOverwatchMode(database, config, secret, headless);
    if (preview.apply) throw new Error('Expected preview');
    await changeOverwatchMode(database, config, secret, { ...headless, apply: true, confirmation: preview.confirmation });
    config.roles.password.minimumLength = 64;
    const admin = { username: 'first-admin', password: 'a'.repeat(64) };
    const bootstrap = await bootstrapHeadlessAdmin(database, config, secret, admin);
    if (bootstrap.apply) throw new Error('Expected bootstrap preview');
    expect(await database.execute('SELECT uid FROM accounts')).toHaveLength(0);
    await database.execute("CREATE FUNCTION fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit unavailable'; END $$");
    await database.execute('CREATE TRIGGER fail_bootstrap_audit BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION fail_audit()');
    await expect(bootstrapHeadlessAdmin(database, config, secret, { ...admin, apply: true, confirmation: bootstrap.confirmation })).rejects.toThrow();
    expect(await database.execute('SELECT uid FROM accounts')).toHaveLength(0);
    await database.execute('DROP TRIGGER fail_bootstrap_audit ON logs');
    await database.execute('DROP FUNCTION fail_audit()');
    const result = await bootstrapHeadlessAdmin(database, config, secret, { ...admin, apply: true, confirmation: bootstrap.confirmation });
    expect(result.apply).toBe(true);
    expect(await database.execute("SELECT uid FROM accounts WHERE role='IT'")).toHaveLength(1);
    expect(await database.execute("SELECT uid FROM accounts WHERE role='admin' AND created_by=(SELECT uid FROM accounts WHERE role='IT')")).toHaveLength(1);
    expect(await database.execute('SELECT id FROM sessions')).toHaveLength(0);
    await expect(bootstrapHeadlessAdmin(database, config, secret, admin)).rejects.toThrow();
  } catch (error) { throw error; } finally { await database.close(); }
});

test('session upgrade preserves ordinary deadlines and never trusts legacy IT tokens', async function sessionUpgrade(): Promise<void> {
  const database = await createEmbeddedAdapter({ schema: 'dovetail_upgrade' });
  try {
    const migrations = readMigrationFiles({ migrationsFolder });
    for (const migration of migrations.slice(0, 10)) for (const statement of migration.sql) if (statement.trim()) await database.execute(statement);
    await database.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ('legacy-it','legacy-it','$argon2id$fixture','IT')");
    await database.execute("INSERT INTO accounts(uid,username,password_hash,role,created_by) VALUES ('legacy-member','legacy-member','$argon2id$fixture','member','legacy-it')");
    for (const [uid, role] of [['legacy-it', 'IT'], ['legacy-member', 'member']])
      await database.execute("INSERT INTO sessions(id,actor_uid,account_uid,role,idle_expires_at,absolute_expires_at) VALUES ($1,$1,$1,$2,'2099-01-01','2099-02-01')", [uid, role]);
    const before = await database.execute('SELECT idle_expires_at,absolute_expires_at FROM sessions ORDER BY id');
    for (const migration of migrations.slice(10)) for (const statement of migration.sql) if (statement.trim()) await database.execute(statement);
    expect(await database.execute('SELECT idle_expires_at,absolute_expires_at FROM sessions ORDER BY id')).toEqual(before);
    const rows = await database.execute<{ id: string; installation_id: string | null; audience: string | null; revoked_at: unknown }>('SELECT id,installation_id,audience,revoked_at FROM sessions ORDER BY id');
    expect(rows[0].installation_id).toBeNull(); expect(rows[0].audience).toBeNull(); expect(rows[0].revoked_at).not.toBeNull();
    expect(rows[1].installation_id).toBe((await readOverwatchPolicy(database)).installationId); expect(rows[1].audience).toBe('site'); expect(rows[1].revoked_at).toBeNull();
  } catch (error) { throw error; } finally { await database.close(); }
});

test('gateway upgrade preserves Cloudflare protection and ordinary sessions while revoking IT authority', async function gatewayUpgrade(): Promise<void> {
  const database = await createEmbeddedAdapter({ schema: 'dovetail_gateway_upgrade' });
  try {
    const migrations = readMigrationFiles({ migrationsFolder });
    for (const migration of migrations.slice(0, 13)) for (const statement of migration.sql) if (statement.trim()) await database.execute(statement);
    await database.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ('upgrade-it','upgrade-it','$argon2id$fixture','IT')");
    await database.execute("INSERT INTO accounts(uid,username,password_hash,role,created_by) VALUES ('upgrade-member','upgrade-member','$argon2id$fixture','member','upgrade-it')");
    const audience = crypto.randomUUID();
    await database.execute("UPDATE overwatch_policy SET mode='wireless',head_role='dovetail_upgrade_head',management_audience=$1,authority_epoch=authority_epoch+1", [audience]);
    for (const [uid, role] of [['upgrade-it', 'IT'], ['upgrade-member', 'member']])
      await database.execute("INSERT INTO sessions(id,actor_uid,account_uid,role,idle_expires_at,absolute_expires_at,operator_ref) VALUES ($1,$1,$1,$2,'2099-01-01','2099-02-01',$3)", [uid, role, role === 'IT' ? 'a'.repeat(64) : null]);
    const [before] = await database.execute<{ installation: string; epoch: string }>('SELECT installation_id AS installation,authority_epoch::text AS epoch FROM overwatch_policy');
    const ordinary = await database.execute("SELECT * FROM sessions WHERE role='member'");
    const migration = migrations[13];
    if (!migration) throw new Error('Gateway migration missing');
    for (const statement of migration.sql) if (statement.trim()) await database.execute(statement);
    const upgraded = await readOverwatchPolicy(database);
    expect(upgraded.installationId).toBe(before.installation);
    expect(upgraded.gatewayProfile).toBe('cloudflare');
    expect(upgraded.managementAudience).toBe(audience);
    expect(upgraded.headRole).toBe('dovetail_upgrade_head');
    expect(upgraded.authorityEpoch).toBe((BigInt(before.epoch) + 1n).toString());
    expect(await database.execute("SELECT * FROM sessions WHERE role='member'")).toEqual(ordinary);
    expect((await database.execute<{ revoked: unknown }>("SELECT revoked_at AS revoked FROM sessions WHERE role='IT'"))[0].revoked).not.toBeNull();
  } catch (error) { throw error; } finally { await database.close(); }
});
