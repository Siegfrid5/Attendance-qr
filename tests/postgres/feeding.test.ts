import { expect, test } from 'bun:test';
import { createApp } from '../../server/app.ts';
import { createFixtureConnection, withPostgresSchema } from '../helpers/postgres.ts';
import { postgresTestTimeout, withRuntimeDatabase } from '../helpers/runtime.ts';
import { createFeedingAdminFixture, feedingFixture } from '../helpers/feeding.ts';
import { httpClient } from '../helpers/phase5.ts';
import { FEEDING_API } from '../../modules/feeding/client/contracts.ts';
import type { Label, Program } from '../../modules/feeding/client/contracts.ts';

const url = process.env.TEST_DATABASE_URL;
(url ? test : test.skip)('real feeding database: restricted grants, concurrent registration and audit rollback', async () => {
    await withPostgresSchema(url!, 'dovetail_feeding_', async (owner, schema) => {
        const feedingAdmin = createFeedingAdminFixture();
        const fixture = await feedingFixture(owner, feedingAdmin);
        const connection = createFixtureConnection(owner, url!, schema);
        try {
            await withRuntimeDatabase(owner, async (db, wrap) => {
                const app = (database: typeof db) => createApp({ ...fixture, database, origin: 'http://localhost' });
                const first = httpClient(app(db)), second = httpClient(app(wrap(connection)));
                const signedIn = await first.login(feedingAdmin.username, feedingAdmin.password);
                expect(signedIn.response.status).toBe(200);
                for (const [key,value] of first.cookies) second.cookies.set(key,value);
                second.setCsrf(signedIn.payload.data.csrfToken);
                const created = await first.request(FEEDING_API + '/programs', 'POST',
                    { name: 'Concurrent pilot fixture', timezone: 'UTC', startsOn: '2025-01-01', endsOn: '2099-12-31' });
                expect(created.status).toBe(201);
                const program = (await created.json()).data as Program;
                const path = FEEDING_API + '/programs/' + program.id + '/participants';
                const request = { name: 'Concurrent registration', requestId: crypto.randomUUID() };
                const responses = await Promise.all([first.request(path,'POST',request), second.request(path,'POST',request)]);
                expect(responses.map(row => row.status)).toEqual([201,201]);
                const [left,right] = await Promise.all(responses.map(async row => (await row.json()).data as Label));
                expect(left).toEqual(right);
                expect(await db.execute('SELECT public_id FROM feeding_participants')).toEqual([{ public_id: left.publicId }]);
                expect(await db.execute('SELECT revision::text FROM feeding_changes ORDER BY feeding_changes.revision')).toEqual([{ revision: '1' }]);
                const [rights] = await db.execute<{ update: boolean; delete: boolean }>(
                    "SELECT has_table_privilege(current_user,'feeding_participants','UPDATE') AS update,has_table_privilege(current_user,'feeding_events','DELETE') AS delete");
                expect(rights).toEqual({ update: false, delete: false });

                await owner.execute("CREATE FUNCTION fail_feeding_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='participant_registered' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
                await owner.execute('CREATE TRIGGER fail_feeding_audit BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION fail_feeding_audit()');
                const newest = { name: 'Rollback fixture', requestId: crypto.randomUUID() };
                const failed = await first.request(path,'POST',newest);
                expect(failed.status).toBe(500);
                expect((await failed.json()).error.requestId).toMatch(/^[a-f0-9-]{36}$/);
                expect(await db.execute('SELECT public_id FROM feeding_participants')).toHaveLength(1);
                expect(await db.execute('SELECT revision::text FROM feeding_changes')).toEqual([{ revision: '1' }]);
                await owner.execute('DROP TRIGGER fail_feeding_audit ON logs');
                expect((await first.request(path,'POST',newest)).status).toBe(201);
                expect(await db.execute('SELECT revision::text FROM feeding_changes ORDER BY feeding_changes.revision')).toEqual([{ revision: '1' },{ revision: '2' }]);
            }, true);
        } finally { await connection.close(); }
    });
}, postgresTestTimeout);
