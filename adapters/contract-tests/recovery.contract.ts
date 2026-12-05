// Host-owner operations run against the same embedded and real database contracts.
import { expect } from 'bun:test';
import type { Database } from '../../core/lib/db.ts';
import { recoverIt, type RecoveryOptions } from '../../scripts/it-recovery.ts';
import { seedDemo } from '../../scripts/seed-demo.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { createReplacementItCredentials, phase5Fixture, phase5Config, application, httpClient, password, itCredentials, IT, totp } from '../../tests/helpers/phase5.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { verifyPassword } from '../../core/auth/password.ts';
import { credentialBinding } from '../../core/auth/it-credentials.ts';
import { TOTP, Secret } from '../../core/lib/totp.ts';
const replacement = createReplacementItCredentials();
const newPassword = 'Phase6 replacement password!';
const errorOf = (operation: Promise<unknown>) => operation.then(() => null, (error: unknown) => error);
async function apply(owner: Database, config: ReturnType<typeof phase5Config>, input: RecoveryOptions) { const preview = await recoverIt(owner, config, input); return recoverIt(owner, config, { ...input, apply: true, confirmation: preview.confirmation }); }
async function otp(owner: Database, seed: string) {
    const [{ now }] = await owner.execute<{
        now: Date | string;
    }>('SELECT clock_timestamp() AS now');
    return new TOTP({ secret: Secret.fromBase32(seed), digits: 6, period: 30, algorithm: 'SHA1' }).generate({ timestamp: new Date(now).getTime() });
}
export async function resetContract(owner: Database) {
    const f = await phase5Fixture(owner), client = httpClient(application(owner, f));
    expect((await client.login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: await totp(owner) })).response.status).toBe(200);
    await owner.execute("UPDATE accounts SET failed_attempts=5,locked_until=now()+interval '15 minutes' WHERE uid=$1", [IT]);
    const before = (await owner.execute('SELECT * FROM accounts WHERE uid=$1', [IT]))[0], counters = await owner.execute('SELECT * FROM uid_counter ORDER BY name');
    const input: RecoveryOptions = { operation: 'reset', uid: IT, expectedGeneration: '1' };
    const preview = await recoverIt(owner, f.config, input);
    expect((await owner.execute('SELECT * FROM accounts WHERE uid=$1', [IT]))[0]).toEqual(before);
    await recoverIt(owner, f.config, { ...input, apply: true, confirmation: preview.confirmation });
    const after = (await owner.execute('SELECT * FROM accounts WHERE uid=$1', [IT]))[0];
    expect(after.uid).toBe(before.uid);
    expect(after.created_by).toBe(before.created_by);
    expect(after.password_hash).toBe(before.password_hash);
    expect(after.last_totp_step).toBe(before.last_totp_step);
    expect(after.it_credential_generation).toBe(before.it_credential_generation);
    expect(after.failed_attempts).toBe(0);
    expect(after.locked_until).toBeNull();
    expect(await owner.execute('SELECT * FROM uid_counter ORDER BY name')).toEqual(counters);
    expect(await owner.execute('SELECT id FROM sessions WHERE account_uid=$1 AND revoked_at IS NULL', [IT])).toHaveLength(0);
    expect(await owner.execute("SELECT id FROM logs WHERE action='it_reset' AND event_class='mandatory'")).toHaveLength(1);
    expect(await errorOf(recoverIt(owner, f.config, { ...input, apply: true, confirmation: preview.confirmation }))).toBeInstanceOf(Error);
    await withRuntimeDatabase(owner, async (runtime) => { expect(await errorOf(recoverIt(runtime, f.config, input))).toBeInstanceOf(Error); });
    await apply(owner, f.config, { ...input, password: newPassword });
    const changed = (await owner.execute<{
        password_hash: string;
        last_totp_step: unknown;
    }>('SELECT password_hash,last_totp_step FROM accounts WHERE uid=$1', [IT]))[0];
    expect(await verifyPassword(newPassword, changed.password_hash, f.config.roles.password)).toBe(true);
    expect(await verifyPassword(password, changed.password_hash, f.config.roles.password)).toBe(false);
    expect(changed.last_totp_step).toBe(before.last_totp_step);
}
export async function transferContract(owner: Database) {
    const f = await phase5Fixture(owner);
    const before = (await owner.execute('SELECT * FROM accounts WHERE uid=$1', [IT]))[0];
    await apply(owner, f.config, { operation: 'transfer', uid: IT, expectedGeneration: '1', username: 'new-owner', password: newPassword, currentCredentials: itCredentials, replacementCredentials: replacement });
    const row = (await owner.execute('SELECT * FROM accounts WHERE uid=$1', [IT]))[0];
    expect(row.uid).toBe(IT);
    expect(row.username).toBe('new-owner');
    expect(row.created_at).toEqual(before.created_at);
    expect(row.created_by).toBe(before.created_by);
    expect(String(row.it_credential_generation)).toBe('2');
    expect(row.it_credential_binding).toBe(await credentialBinding(replacement));
    expect(row.last_totp_step).toBeNull();
    await withRuntimeDatabase(owner, async (runtime) => {
        const stale = httpClient(application(runtime, f));
        expect((await stale.login('new-owner', newPassword, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: await totp(owner) })).response.status).toBe(401);
        expect((await owner.execute('SELECT failed_attempts FROM accounts WHERE uid=$1', [IT]))[0].failed_attempts).toBe(0);
        const wrongBinding = { ...replacement, loginSecret: Buffer.alloc(32, 9).toString('base64url') };
        expect((await httpClient(application(runtime, { ...f, it: wrongBinding }), 'http://localhost', '127.0.0.7').login('new-owner', newPassword, replacement.loginPath + '/session', { secret: wrongBinding.loginSecret, totp: await otp(owner, replacement.totpSecret) })).response.status).toBe(401);
        expect((await owner.execute('SELECT failed_attempts FROM accounts WHERE uid=$1', [IT]))[0].failed_attempts).toBe(0);
        const fresh = httpClient(application(runtime, { ...f, it: replacement }));
        const result = await fresh.login('new-owner', newPassword, replacement.loginPath + '/session', { secret: replacement.loginSecret, totp: await otp(owner, replacement.totpSecret) });
        expect(result.response.status).toBe(200);
        expect(result.payload.data.actor.uid).toBe(IT);
        expect(result.payload.data.actor).not.toHaveProperty('itCredentialGeneration');
        expect(JSON.stringify(result.payload)).not.toContain(row.it_credential_binding as string);
        expect((await httpClient(application(runtime, { ...f, it: replacement }), 'http://localhost', '127.0.0.4').login('IT', password, replacement.loginPath + '/session', { secret: replacement.loginSecret, totp: await otp(owner, replacement.totpSecret) })).response.status).toBe(401);
    });
    expect(await errorOf(recoverIt(owner, f.config, { operation: 'reset', uid: IT, expectedGeneration: '1' }))).toBeInstanceOf(Error);
}
export async function rotationContract(owner: Database) {
    const f = await phase5Fixture(owner);
    await owner.execute('UPDATE accounts SET last_totp_step=123,failed_attempts=2 WHERE uid=$1', [IT]);
    const before = (await owner.execute('SELECT password_hash FROM accounts WHERE uid=$1', [IT]))[0];
    const next = { ...replacement, totpSecret: itCredentials.totpSecret };
    await apply(owner, f.config, { operation: 'rotate', uid: IT, expectedGeneration: '1', currentCredentials: itCredentials, replacementCredentials: next });
    const after = (await owner.execute('SELECT password_hash,last_totp_step,it_credential_generation FROM accounts WHERE uid=$1', [IT]))[0];
    expect(after.password_hash).toBe(before.password_hash);
    expect(String(after.last_totp_step)).toBe('123');
    expect(String(after.it_credential_generation)).toBe('2');
    const next2 = { ...replacement, loginSecret: Buffer.alloc(32, 2).toString('base64url'), generation: '3' };
    await apply(owner, f.config, { operation: 'rotate', uid: IT, expectedGeneration: '2', currentCredentials: next, replacementCredentials: next2 });
    expect((await owner.execute('SELECT last_totp_step FROM accounts WHERE uid=$1', [IT]))[0].last_totp_step).toBeNull();
}
export async function rollbackContract(owner: Database) {
    const f = await phase5Fixture(owner);
    expect((await httpClient(application(owner, f)).login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: await totp(owner) })).response.status).toBe(200);
    const input: RecoveryOptions = { operation: 'transfer', uid: IT, expectedGeneration: '1', username: 'rollback-owner', password: newPassword, currentCredentials: itCredentials, replacementCredentials: replacement };
    const preview = await recoverIt(owner, f.config, input);
    const before = await owner.execute('SELECT * FROM accounts ORDER BY uid'), sessions = await owner.execute('SELECT * FROM sessions');
    await owner.execute("CREATE FUNCTION refuse_recovery_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected audit failure'; END $$");
    await owner.execute('CREATE TRIGGER refuse_recovery_audit BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION refuse_recovery_audit()');
    try {
        expect(await errorOf(recoverIt(owner, f.config, { ...input, apply: true, confirmation: preview.confirmation }))).toBeInstanceOf(Error);
        expect(await owner.execute('SELECT * FROM accounts ORDER BY uid')).toEqual(before);
        expect(await owner.execute('SELECT * FROM sessions')).toEqual(sessions);
    }
    finally {
        await owner.execute('DROP TRIGGER refuse_recovery_audit ON logs');
        await owner.execute('DROP FUNCTION refuse_recovery_audit()');
    }
}
const demo = () => ({ isolated: true, accounts: { IT: { username: 'demo-owner', password }, admin: { username: 'demo-admin', password }, member: { username: 'demo-member', password }, 'view-only': { username: 'demo-view', password } }, it: itCredentials });
export async function demoContract(owner: Database) {
    await applyMigrations(owner);
    const config = phase5Config(), input = demo();
    expect(await seedDemo(owner, config, input)).toEqual({ apply: false, roles: ['IT', 'admin', 'member', 'view-only'] });
    expect(await owner.execute('SELECT * FROM accounts')).toHaveLength(0);
    const result = await seedDemo(owner, config, { ...input, apply: true });
    expect(result.apply).toBe(true);
    const rows = await owner.execute('SELECT * FROM accounts ORDER BY role');
    expect(rows).toHaveLength(4);
    const it = rows.find(r => r.role === 'IT')!;
    expect(it.it_credential_binding).toBe(await credentialBinding(itCredentials));
    for (const row of rows.filter(r => r.role !== 'IT'))
        expect(row.created_by).toBe(it.uid);
    expect((await owner.execute("SELECT value::text FROM uid_counter WHERE name='account'"))[0].value).toBe('4');
    expect(await owner.execute("SELECT id FROM logs WHERE action='demo_account_created' AND event_class='mandatory'")).toHaveLength(4);
    expect(await errorOf(seedDemo(owner, config, { ...input, apply: true }))).toBeInstanceOf(Error);
    expect(await owner.execute('SELECT uid FROM accounts')).toHaveLength(4);
}
export async function demoRollbackContract(owner: Database) {
    await applyMigrations(owner);
    const config = phase5Config(), input = demo(), before = await owner.execute('SELECT * FROM uid_counter ORDER BY name');
    input.accounts.admin.username = input.accounts.IT.username.toUpperCase();
    expect(await errorOf(seedDemo(owner, config, { ...input, apply: true }))).toBeInstanceOf(Error);
    expect(await owner.execute('SELECT * FROM uid_counter ORDER BY name')).toEqual(before);
    input.accounts.admin.username = 'demo-admin';
    input.accounts.member.password = 'short';
    expect(await errorOf(seedDemo(owner, config, { ...input, apply: true }))).toBeInstanceOf(Error);
    input.accounts.member.password = password;
    await owner.execute("CREATE FUNCTION refuse_demo_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected audit failure'; END $$");
    await owner.execute('CREATE TRIGGER refuse_demo_audit BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION refuse_demo_audit()');
    try {
        expect(await errorOf(seedDemo(owner, config, { ...input, apply: true }))).toBeInstanceOf(Error);
        expect(await owner.execute('SELECT * FROM accounts')).toHaveLength(0);
        expect(await owner.execute('SELECT * FROM uid_counter ORDER BY name')).toEqual(before);
        expect(await owner.execute('SELECT * FROM logs')).toHaveLength(0);
    }
    finally {
        await owner.execute('DROP TRIGGER refuse_demo_audit ON logs');
        await owner.execute('DROP FUNCTION refuse_demo_audit()');
    }
}
export async function demoExistingDataContract(owner: Database) { await applyMigrations(owner); const before = await owner.execute('SELECT * FROM uid_counter ORDER BY name'); await owner.execute("INSERT INTO logs(action,outcome,event_class,event_kind) VALUES ('existing_history','success','mandatory','maintenance')"); expect(await errorOf(seedDemo(owner, phase5Config(), { ...demo(), apply: true }))).toBeInstanceOf(Error); expect(await owner.execute('SELECT * FROM accounts')).toHaveLength(0); expect(await owner.execute('SELECT * FROM logs')).toHaveLength(1); expect(await owner.execute('SELECT * FROM uid_counter ORDER BY name')).toEqual(before); }
export const recoveryContracts: Array<[
    string,
    (owner: Database) => Promise<void>
]> = [['reset, stale preview and restricted-owner refusal', resetContract], ['same-UID transfer and generation-aware login', transferContract], ['rotation preserves password and resets replay only on seed change', rotationContract], ['recovery audit failure rolls back', rollbackContract], ['atomic empty demo and refusal to overwrite', demoContract], ['invalid demo and audit failure consume no counters', demoRollbackContract], ['demo refuses existing non-account application data', demoExistingDataContract]];
