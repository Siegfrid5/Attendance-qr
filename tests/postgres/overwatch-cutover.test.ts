import { test, expect } from 'bun:test';
import type { DatabaseTransaction, Database } from '../../core/lib/db.ts';
import { withPostgresSchema, createFixtureConnection } from '../helpers/postgres.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';
import { fixtureRoles, quoteIdentifier } from '../helpers/fixture-roles.ts';
import { phase5Fixture, secret, MEMBER } from '../helpers/phase5.ts';
import { changeOverwatchMode } from '../../scripts/overwatch-mode.ts';
import { reviewedRuntimeGrants } from '../../scripts/database-admin.ts';
import { readOverwatchPolicy } from '../../core/auth/overwatch-policy.ts';
import { IT_CUTOVER_LOCK } from '../../core/auth/it-authority.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? '')) throw new Error('CI REQUIRES TEST_DATABASE_URL: Overwatch cutover');
const integration = url ? test : test.skip;
const BARRIER_TIMEOUT_MS = 15000;
async function barrier<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([pending, new Promise<never>(function timeout(_, reject): void { timer = setTimeout(function expired(): void { reject(new Error('Overwatch cutover barrier timed out')); }, BARRIER_TIMEOUT_MS); })]); }
  catch (error) { throw error; } finally { clearTimeout(timer); }
}

async function waitForLock(database: Database, pid: number): Promise<void> {
  try {
    const until = Date.now() + BARRIER_TIMEOUT_MS;
    while (Date.now() < until) {
      const [{ blocked }] = await database.execute<{ blocked: boolean }>('SELECT cardinality(pg_blocking_pids($1))>0 AS blocked', [pid]);
      if (blocked) return;
      await new Promise<void>(function delay(resolve): void { setTimeout(resolve, 5); });
    }
    throw new Error('Expected actual PostgreSQL lock wait');
  } catch (error) { throw error; }
}
for (const gatewayProfile of ['direct', 'cloudflare'] as const) integration('real Overwatch ' + gatewayProfile + ' profile replacement: serializes active head SQL and fences a statement waiting on the old policy', async function cutoverRace(): Promise<void> {
  try {
    await withPostgresSchema(url!, 'dovetail_cutover_', async function fixture(owner, schema): Promise<void> {
      const f = await phase5Fixture(owner), headRole = 'dovetail_head_' + crypto.randomUUID().replaceAll('-', '');
      const head = createFixtureConnection(owner, url!), control = createFixtureConnection(owner, url!);
      const releaseWrite = Promise.withResolvers<void>(), enteredWrite = Promise.withResolvers<void>();
      const releaseCutover = Promise.withResolvers<void>(), enteredCutover = Promise.withResolvers<void>(), invokedSql = Promise.withResolvers<void>();
      let pendingWrite: Promise<unknown> | undefined, pendingCutover: Promise<unknown> | undefined, delayedWrite: Promise<unknown> | undefined;
      try {
        const [{ pid: controlPid }] = await control.execute<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        const [{ pid: headPid }] = await head.execute<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await fixtureRoles(owner).create(owner, headRole, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
        await reviewedRuntimeGrants(owner, schema, headRole);
        const policy = await readOverwatchPolicy(owner), wireless = { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'wireless', headRole, audience: crypto.randomUUID(), gatewayProfile } as const;
        const preview = await changeOverwatchMode(owner, f.config, secret, wireless);
        if (preview.apply) throw new Error('Expected preview');
        await changeOverwatchMode(owner, f.config, secret, { ...wireless, apply: true, confirmation: preview.confirmation });
        const replacementRole = 'dovetail_head_' + crypto.randomUUID().replaceAll('-', '');
        await fixtureRoles(owner).create(owner, replacementRole, 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
        await reviewedRuntimeGrants(owner, schema, replacementRole);
        pendingWrite = head.transaction(async function activeWrite(tx): Promise<void> {
          try {
            await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(headRole));
            await tx.execute('UPDATE accounts SET failed_attempts=1 WHERE uid=$1', [MEMBER]);
            enteredWrite.resolve(); await barrier(releaseWrite.promise);
          } catch (error) { throw error; }
        });
        await barrier(enteredWrite.promise);
        const before = await readOverwatchPolicy(control), intent = { installationId: before.installationId, expectedEpoch: before.authorityEpoch,
          mode: 'wireless', headRole: replacementRole, audience: crypto.randomUUID(), gatewayProfile: gatewayProfile === 'direct' ? 'cloudflare' : 'direct' } as const;
        // The exclusive lock must wait for the already-authorized SQL transaction.
        let acquired = false;
        pendingCutover = control.transaction(async function exclusive(tx): Promise<void> {
          try { await tx.execute(IT_CUTOVER_LOCK); acquired = true; }
          catch (error) { throw error; }
        });
        await waitForLock(owner, controlPid);
        expect(acquired).toBe(false);
        releaseWrite.resolve(); await barrier(pendingWrite); await barrier(pendingCutover);
        const next = await changeOverwatchMode(control, f.config, secret, intent);
        if (next.apply) throw new Error('Expected preview');
        const paused = { ...control, transaction: <T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> => control.transaction(async function pause(tx): Promise<T> {
          try { return await operation({ ...tx, execute: async function execute<Row extends object>(query: string, args?: unknown[]): Promise<Row[]> {
            try { const rows = await tx.execute<Row>(query, args); if (query.startsWith('UPDATE overwatch_policy SET mode=')) { enteredCutover.resolve(); await barrier(releaseCutover.promise); } return rows; }
            catch (error) { throw error; }
          } }); } catch (error) { throw error; }
        }) };
        pendingCutover = changeOverwatchMode(paused, f.config, secret, { ...intent, apply: true, confirmation: next.confirmation });
        await barrier(enteredCutover.promise);
        delayedWrite = head.transaction(async function oldSnapshot(tx): Promise<unknown[]> {
          try {
            await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(headRole));
            invokedSql.resolve();
            return await tx.execute('UPDATE accounts SET failed_attempts=99 WHERE uid=$1 RETURNING uid', [MEMBER]);
          } catch (error) { throw error; }
        });
        await barrier(invokedSql.promise);
        await waitForLock(owner, headPid);
        releaseCutover.resolve(); await barrier(pendingCutover);
        expect(await barrier(delayedWrite)).toEqual([]);
        expect((await owner.execute<{ attempts: number }>('SELECT failed_attempts AS attempts FROM accounts WHERE uid=$1', [MEMBER]))[0].attempts).toBe(1);
      } catch (error) { throw error; } finally {
        releaseWrite.resolve(); releaseCutover.resolve();
        await Promise.allSettled([pendingWrite, pendingCutover, delayedWrite]);
        await head.close(); await control.close();
      }
    });
  } catch (error) { throw error; }
}, postgresTestTimeout);
