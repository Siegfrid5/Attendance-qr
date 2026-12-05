// Identical policy/grant/startup assertions run against embedded and real restricted Postgres.
import { expect } from 'bun:test';
import type { Database, DatabaseAdapter } from '../../core/lib/db.ts';
import { readOverwatchPolicy } from '../../core/auth/overwatch-policy.ts';
import { applyMigrations } from '../../scripts/migrate.ts';
import { reviewedRuntimeGrants } from '../../scripts/database-admin.ts';
import { createServer } from '../../server/factory.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { phase5Fixture, secret, itCredentials } from '../../tests/helpers/phase5.ts';
import { rejected } from './accounts.contract.ts';

export async function runOverwatchPolicyContract(owner: Database): Promise<void> {
  try {
    const fixture = await phase5Fixture(owner), before = await readOverwatchPolicy(owner);
    await applyMigrations(owner);
    expect(await readOverwatchPolicy(owner)).toEqual(before);
    const [{ schema }] = await owner.execute<{ schema: string }>('SELECT current_schema() AS schema');
    for (const query of ["UPDATE overwatch_policy SET mode='headless'", "UPDATE overwatch_policy SET mode='wireless'",
      'UPDATE overwatch_policy SET authority_epoch=0', 'INSERT INTO overwatch_policy(singleton) VALUES (2)'])
      await rejected(owner.execute(query));
    await withRuntimeDatabase(owner, async function runtimePolicy(runtime): Promise<void> {
      try {
        await reviewedRuntimeGrants(owner, schema);
        expect(await readOverwatchPolicy(runtime, before.installationId)).toEqual(before);
        const [grants] = await runtime.execute<{ read: boolean; write: boolean }>(
          "SELECT has_table_privilege(current_user,'overwatch_policy','SELECT') AS read, has_table_privilege(current_user,'overwatch_policy','INSERT,UPDATE,DELETE,TRUNCATE') AS write");
        expect(grants).toEqual({ read: true, write: false });
        for (const query of ['INSERT INTO overwatch_policy(singleton) VALUES (1)',
          "UPDATE overwatch_policy SET management_audience='local'", 'DELETE FROM overwatch_policy',
          'TRUNCATE overwatch_policy', 'ALTER TABLE overwatch_policy DISABLE ROW LEVEL SECURITY'])
          await rejected(runtime.execute(query));
        // Even an accidental DML grant cannot authorize writes: policy has SELECT-only RLS.
        await owner.execute('GRANT UPDATE,DELETE ON overwatch_policy TO dovetail_runtime');
        expect(await runtime.execute('DELETE FROM overwatch_policy RETURNING singleton')).toHaveLength(0);
        expect(await runtime.execute("UPDATE overwatch_policy SET mode='local' RETURNING singleton")).toHaveLength(0);
        await reviewedRuntimeGrants(owner, schema);
        const server = await createServer({ DATABASE_URL: 'postgres://unused.invalid/test', APP_ORIGIN: fixture.origin,
          NODE_ENV: 'development', DEV_INSECURE_LOCALHOST: 'true', DOVETAIL_STORAGE_ADAPTER: 'local',
          SESSION_SECRET: secret, IT_LOGIN_SECRET: secret, IT_TOTP_SECRET: itCredentials.totpSecret,
          IT_LOGIN_PATH: itCredentials.loginPath, DOVETAIL_INSTALLATION_ID: before.installationId }, {
          dependencies: { database: function runtimeDatabase(): DatabaseAdapter { return { ...runtime, close: async function closeFixture(): Promise<void> {} }; },
            registry: async function fixtureRegistry(): Promise<typeof fixture.registry> { return fixture.registry; },
            storage: function fixtureStorage(): typeof fixture.storage { return fixture.storage; } },
        });
        try {
          const response = await server.app.fetch(new Request(fixture.origin + '/api/auth/session'));
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ data: { actor: null, csrfToken: null } });
        } finally { await server.close(); }
      } catch (error) { throw error; }
    });
    await owner.execute('DELETE FROM overwatch_policy');
    await rejected(readOverwatchPolicy(owner));
    // Migration replay must not repair an owner-deleted identity by silently creating a new installation.
    await applyMigrations(owner);
    await rejected(readOverwatchPolicy(owner));
  } catch (error) { throw error; }
}
