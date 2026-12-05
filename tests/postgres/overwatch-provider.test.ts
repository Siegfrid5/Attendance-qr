import { test, expect } from 'bun:test';
import { withPostgresSchema } from '../helpers/postgres.ts';
import { fixtureRoles, quoteIdentifier } from '../helpers/fixture-roles.ts';
import { withAdditionalAuditRecipients } from '../helpers/privilege-audit.ts';
import { postgresTestTimeout } from '../helpers/runtime.ts';
import { phase5Fixture } from '../helpers/phase5.ts';
import { assertPrivateSchema } from '../../scripts/database-privileges.ts';
import { rejected } from '../../adapters/contract-tests/accounts.contract.ts';

const url = process.env.TEST_DATABASE_URL;
if (!url && ['true', '1'].includes(process.env.CI ?? '')) throw new Error('CI REQUIRES TEST_DATABASE_URL: provider bypass');
(url ? test : test.skip)('real provider boundary: BYPASSRLS cannot replace revoked object grants', async function providerBoundary(): Promise<void> {
  try {
    await withPostgresSchema(url!, 'dovetail_provider_boundary_', async function fixture(owner, schema): Promise<void> {
      const roles = fixtureRoles(owner), role = 'dovetail_provider_' + crypto.randomUUID().replaceAll('-', '');
      await roles.create(owner, role);
      await roles.administrator.execute('ALTER ROLE ' + quoteIdentifier(role) + ' BYPASSRLS');
      try {
        await phase5Fixture(owner);
        await owner.execute('GRANT USAGE ON SCHEMA ' + quoteIdentifier(schema) + ' TO ' + quoteIdentifier(role));
        for (const table of ['accounts', 'sessions', 'logs', 'overwatch_policy'])
          await rejected(owner.transaction(async function denied(tx): Promise<unknown[]> {
            try { await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(role)); return await tx.execute('SELECT * FROM ' + table); }
            catch (error) { throw error; }
          }));
        const audit = withAdditionalAuditRecipients(owner, [role]);
        await assertPrivateSchema(audit, schema);
        await owner.execute('GRANT SELECT ON accounts TO ' + quoteIdentifier(role));
        await rejected(assertPrivateSchema(audit, schema));
        // Demonstrate why the grant audit is mandatory even when application RLS is present.
        const rows = await owner.transaction(async function bypass(tx): Promise<unknown[]> {
          try { await tx.execute('SET LOCAL ROLE ' + quoteIdentifier(role)); return await tx.execute("SELECT uid FROM accounts WHERE role='IT'"); }
          catch (error) { throw error; }
        });
        expect(rows).toHaveLength(1);
        await owner.execute('REVOKE SELECT ON accounts FROM ' + quoteIdentifier(role));
        await assertPrivateSchema(audit, schema);
      } catch (error) { throw error; } finally {
        await owner.execute('REVOKE ALL ON accounts FROM ' + quoteIdentifier(role));
        await owner.execute('REVOKE ALL ON SCHEMA ' + quoteIdentifier(schema) + ' FROM ' + quoteIdentifier(role));
        await roles.administrator.execute('ALTER ROLE ' + quoteIdentifier(role) + ' NOBYPASSRLS');
        await roles.drop(role);
      }
    });
  } catch (error) { throw error; }
}, postgresTestTimeout);
