import { expect, test } from 'bun:test';
import { CompactEncrypt, importJWK } from 'jose';
import { PDFDocument } from 'pdf-lib';
import { createApp } from '../../server/app.ts';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { createFeedingAdminFixture, feedingFixture } from '../helpers/feeding.ts';
import { httpClient } from '../helpers/phase5.ts';
import { FEEDING_API, programDate, readPublicId } from '../../modules/feeding/client/contracts.ts';
import type { DeltaPage, DeviceStatus, EventInput, FoodSuggestion, Label, LedgerPage, Meal, Preparation, Program, RecoveryPreview, Review, SetupStatus, UploadOutcome } from '../../modules/feeding/client/contracts.ts';
import { sampleStock } from '../../modules/feeding/client/print-stock.ts';

async function data<T>(response: Response): Promise<T> {
    const payload = await response.json();
    if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + JSON.stringify(payload));
    return payload.data as T;
}
async function renew(client: ReturnType<typeof httpClient>): Promise<Response> {
    client.setCsrf((await data<{ csrfToken: string }>(await client.request('/api/auth/csrf'))).csrfToken);
    return client.request('/api/auth/feeding/renew', 'POST', {});
}
async function envelope(prepared: Preparation, event: EventInput): Promise<{ id: string; ciphertext: string }> {
    const key = await importJWK(prepared.queueKey, 'RSA-OAEP-256');
    return { id: event.id, ciphertext: await new CompactEncrypt(new TextEncoder().encode(JSON.stringify({ grant: prepared.grant, event })))
        .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' }).encrypt(key) };
}

test('feeding staff privacy, issued labels, replay, corrections, and revoked-device recovery', async () => {
    const owner = await createEmbeddedAdapter({ schema: 'dovetail_feeding_test' });
    try {
        const feedingAdmin = createFeedingAdminFixture();
        const setup = await feedingFixture(owner, feedingAdmin);
        const app = createApp({ ...setup, database: owner, origin: 'http://localhost' });
        const admin = httpClient(app), peer = httpClient(app), officer = httpClient(app), otherPhone = httpClient(app);
        expect((await officer.request('/api/modules')).status).toBe(401);
        expect((await officer.request('/api/ui/page?path=/feeding')).status).toBe(401);
        expect(await owner.execute('SELECT id FROM sessions')).toHaveLength(0);
        expect((await admin.login(feedingAdmin.username, feedingAdmin.password)).response.status).toBe(200);
        const account = (username: string, role: string) => ({ username, role, password: feedingAdmin.password, status: 'active', subset: null });
        expect(await data<{ username: string }>(await admin.request('/api/accounts', 'POST', account('second-admin','admin')))).toEqual({ username: 'second-admin' });
        expect((await peer.login('second-admin', feedingAdmin.password)).response.status).toBe(200);
        expect(await data<{ username: string }>(await peer.request('/api/accounts', 'POST', account('station-officer','member')))).toEqual({ username: 'station-officer' });
        expect(await data<{ admins: string[]; officers: string[] }>(await peer.request('/api/accounts'))).toEqual({ admins: [feedingAdmin.username, 'second-admin'], officers: ['station-officer'] });
        expect(await data<{ username: string }>(await peer.request('/api/accounts/' + setup.adminUid))).toEqual({ username: feedingAdmin.username });
        expect((await peer.request('/api/accounts/' + setup.adminUid, 'PATCH', { password: feedingAdmin.password })).status).toBe(403);
        expect((await peer.request('/api/accounts', 'POST', account('viewer','view-only'))).status).toBe(403);
        expect((await officer.login('station-officer', feedingAdmin.password)).response.status).toBe(200);
        expect((await officer.request('/api/accounts')).status).toBe(403);
        expect(await data<Program[]>(await officer.request(FEEDING_API + '/programs'))).toEqual([]);

        const today = new Date().toISOString().slice(0,10);
        const program = await data<Program>(await peer.request(FEEDING_API + '/programs','POST',{ name: 'Two-day fixture', timezone: 'UTC', startsOn: '2025-01-01', endsOn: '2099-12-31' }));
        const path = FEEDING_API + '/programs/' + program.id;
        const meal = await data<Meal>(await peer.request(path + '/meals','POST',{ name: 'Lunch', serviceDate: today }));
        const dayOne = await data<Meal>(await peer.request(path + '/meals','POST',{ name: 'Lunch', serviceDate: '2025-01-01' }));
        expect((await officer.request(path + '/logs')).status).toBe(403);
        await data(await peer.request(path + '/officers','PUT',{ username: 'station-officer', active: true }));
        const registration = { requestId: crypto.randomUUID(), name: 'María Santos' };
        const participant = await data<Label>(await peer.request(path + '/participants','POST',registration));
        expect(await data<Label>(await peer.request(path + '/participants','POST',registration))).toEqual(participant);
        const other = await data<Label>(await peer.request(path + '/participants','POST',{ ...registration, requestId: crypto.randomUUID() }));
        expect(other.publicId).not.toBe(participant.publicId);
        expect(readPublicId(participant.qrPayload)).toBe(participant.publicId);
        expect((await peer.request(path + '/participants','POST',{ ...registration, name: 'Other name' })).status).toBe(409);
        expect((await peer.request(path + '/labels-downloaded', 'PUT')).status).toBe(400);
        for (const kind of ['card','wristband'] as const) {
            // A card sheet fits two participants across. Even a client that still sends
            // two columns for wristbands must get one participant per row.
            const stock = { ...sampleStock[kind], columns: 2, rows: 1 };
            const pdf = await peer.request(path + '/print','POST',{ kind, stock, selected: [participant.enrollmentId, other.enrollmentId] });
            expect(pdf.status).toBe(200);
            expect(pdf.headers.get('content-type')).toBe('application/pdf');
            const document = await PDFDocument.load(await pdf.arrayBuffer());
            expect(document.getPageCount()).toBe(kind === 'wristband' ? 2 : 1);
        }
        expect((await data<SetupStatus>(await peer.request(path + '/setup'))).labelsDownloaded).toBe(false);
        await data(await peer.request(path + '/labels-downloaded', 'PUT'));
        await data(await peer.request(path + '/labels-downloaded', 'PUT'));
        expect(await owner.execute("SELECT target_uid FROM logs WHERE action='labels_downloaded'")).toEqual([{ target_uid: program.id }]);
        expect(await data<SetupStatus>(await peer.request(path + '/setup'))).toEqual({
            rounds: 2, firstRound: 'Lunch', firstDate: '2025-01-01', officers: 1, participants: 2, labelsExported: true, labelsDownloaded: true, foods: 0,
        });

        const phone = await data<{ deviceId: string }>(await officer.request(FEEDING_API + '/devices','POST',{ label: 'Fixture phone', remember: true }));
        const ready = await data<Preparation>(await officer.request(path + '/prepare','POST',{}));
        const snapshot = await data<DeltaPage>(await officer.request(path + '/changes?after=0&through=' + ready.checkpoint));
        expect(snapshot.complete).toBe(true);
        expect(snapshot.changes.filter(row => row.kind === 'participant')).toHaveLength(2);
        officer.cookies.delete('dovetail_session');
        const refreshed = await renew(officer);
        expect(refreshed.status).toBe(200);
        officer.setCsrf((await data<{ csrfToken: string }>(refreshed)).csrfToken);

        const eventBase = { capturedAt: new Date().toISOString(), offsetMinutes: 0, mealId: meal.id, enrollmentId: participant.enrollmentId };
        const scan = { ...eventBase, kind: 'scan' as const, publicId: participant.publicId };
        const cancel = { ...scan, id: crypto.randomUUID() }, finalScan = { ...scan, id: crypto.randomUUID() };
        const handover = { ...eventBase, id: crypto.randomUUID(), kind: 'handover' as const, parentId: finalScan.id, quantity: 1, repeatAcknowledged: false };
        const firstBatch = await Promise.all([cancel, finalScan, handover].map(row => envelope(ready, row)));
        const first = await data<UploadOutcome[]>(await officer.request(path + '/events','POST',firstBatch));
        expect(first.map(row => row.outcome)).toEqual(['accepted','accepted','accepted']);
        const replay = await data<UploadOutcome[]>(await officer.request(path + '/events','POST',firstBatch));
        expect(replay).toEqual(first.map(row => 'receivedAt' in row ? { ...row, outcome: 'already_committed' } : row));
        expect((await data<UploadOutcome[]>(await officer.request(path + '/events','POST',[await envelope(ready, { ...handover, quantity: 2 })])))[0].outcome).toBe('held');
        const initialLog = await data<LedgerPage>(await peer.request(path + '/logs'));
        expect(initialLog.rows.filter(row => row.kind === 'scan')).toHaveLength(2);
        expect(initialLog.totals).toEqual({ people: 1, handouts: 1, byDay: [{ serviceDate: today, people: 1, handouts: 1 }],
            byRound: [{ serviceDate: today, round: 'Lunch', handouts: 1 }], byFood: [{ name: 'Food unspecified', unit: 'package', quantity: 1 }] });
        expect(initialLog.rows.find(row => row.id === handover.id)?.officer).toBe('station-officer');

        await otherPhone.login('station-officer', feedingAdmin.password);
        await data(await otherPhone.request(FEEDING_API + '/devices','POST',{ label: 'Second phone', remember: false }));
        const secondReady = await data<Preparation>(await otherPhone.request(path + '/prepare','POST',{}));
        const secondScan = { ...scan, id: crypto.randomUUID() };
        const repeat = { ...handover, id: crypto.randomUUID(), parentId: secondScan.id };
        await data(await otherPhone.request(path + '/events','POST',await Promise.all([secondScan, repeat].map(row => envelope(secondReady, row)))));
        const repeated = await data<LedgerPage>(await peer.request(path + '/logs'));
        expect(repeated.rows.filter(row => row.needsReview)).toHaveLength(2);
        expect(repeated.totals.byFood[0].quantity).toBe(2);
        await data(await peer.request(path + '/reviews','POST',{ eventId: repeat.id, decision: 'void', reason: 'Fixture duplicate entry' }));
        expect((await data<LedgerPage>(await peer.request(path + '/logs'))).totals.byFood[0].quantity).toBe(1);

        const lateScan = { ...scan, id: crypto.randomUUID(), mealId: dayOne.id };
        const lateHandover = { ...handover, id: crypto.randomUUID(), mealId: dayOne.id, parentId: lateScan.id };
        const late = await Promise.all([lateScan, lateHandover].map(row => envelope(ready, row)));
        await data(await peer.request(path + '/devices/' + phone.deviceId,'DELETE',{}));
        expect((await officer.request(path + '/events','POST',late)).status).toBe(401);
        expect((await renew(officer)).status).toBe(401);
        const recoveringAdmin = httpClient(app);
        recoveringAdmin.cookies.set('feeding_device', officer.cookies.get('feeding_device')!);
        await recoveringAdmin.login('second-admin', feedingAdmin.password);
        const recovery = await data<RecoveryPreview>(await recoveringAdmin.request(path + '/recovery/preview','POST',late));
        expect(recovery.events.map(row => row.officer)).toEqual(['station-officer','station-officer']);
        const result = await data<UploadOutcome[]>(await recoveringAdmin.request(path + '/recovery/apply','POST',
            { items: late, confirmation: recovery.confirmation, reason: 'Recovered at close' }));
        expect(result.map(row => row.outcome)).toEqual(['accepted','accepted']);
        const changed = await data<DeltaPage>(await otherPhone.request(path + '/changes?after=' + secondReady.checkpoint));
        expect(changed.changes.some(row => row.kind === 'handover' && row.row.id === lateHandover.id)).toBe(true);
        const final = await data<LedgerPage>(await peer.request(path + '/logs'));
        expect(final.totals).toEqual({ people: 1, handouts: 2,
            byDay: [{ serviceDate: '2025-01-01', people: 1, handouts: 1 }, { serviceDate: today, people: 1, handouts: 1 }],
            byRound: [{ serviceDate: '2025-01-01', round: 'Lunch', handouts: 1 }, { serviceDate: today, round: 'Lunch', handouts: 1 }],
            byFood: [{ name: 'Food unspecified', unit: 'package', quantity: 2 }] });
        expect(final.rows.find(row => row.id === lateHandover.id)).toMatchObject({ recoveredBy: 'second-admin', officer: 'station-officer', clockWarning: true });
        expect((await recoveringAdmin.request(FEEDING_API + '/devices','POST',{ label: 'Review laptop', remember: true })).status).toBe(403);
        const laptop = await data<{ deviceId: string }>(await admin.request(FEEDING_API + '/devices','POST',{ label: 'Review laptop', remember: true }));
        const devices = await data<DeviceStatus[]>(await peer.request(path + '/devices'));
        expect(devices.find(row => row.deviceId === laptop.deviceId)).toMatchObject({ label: 'Review laptop', staff: feedingAdmin.username, pending: null });
        await data(await peer.request(path + '/devices/' + laptop.deviceId,'DELETE',{}));
        expect((await renew(admin)).status).toBe(401);
    } finally { await owner.close(); }
}, 30_000);

test('ending a program updates the report and keeps offline receipts captured before the cutoff', async () => {
    const owner = await createEmbeddedAdapter({ schema: 'dovetail_feeding_end_test' });
    try {
        const credentials = createFeedingAdminFixture();
        const setup = await feedingFixture(owner, credentials);
        const app = createApp({ ...setup, database: owner, origin: 'http://localhost' });
        const admin = httpClient(app), officer = httpClient(app);
        await admin.login(credentials.username, credentials.password);
        const username = 'closing-officer';
        await data(await admin.request('/api/accounts', 'POST', { username, password: credentials.password, role: 'member', status: 'active', subset: null }));
        await officer.login(username, credentials.password);
        const timezone = 'Pacific/Kiritimati', now = Date.now(), day = 86_400_000;
        const created = (name: string, startsOn: string, endsOn: string): Promise<Program> => admin.request(
            FEEDING_API + '/programs', 'POST', { name, timezone, startsOn, endsOn }).then(data<Program>);
        const today = programDate(new Date(now), timezone), tomorrow = programDate(new Date(now + day), timezone);
        const yesterday = programDate(new Date(now - day), timezone);
        const ongoing = await created('Closing early', yesterday, tomorrow);
        const finished = await created('Already finished', yesterday, yesterday);
        const upcoming = await created('Yet to start', tomorrow, tomorrow);
        const path = FEEDING_API + '/programs/' + ongoing.id;
        for (const other of [finished, upcoming]) {
            expect((await admin.request(FEEDING_API + '/programs/' + other.id + '/end', 'PUT')).status).toBe(409);
        }
        await data(await admin.request(path + '/officers', 'PUT', { username, active: true }));
        expect((await officer.request(path + '/end', 'PUT')).status).toBe(403);
        const meal = await data<Meal>(await admin.request(path + '/meals', 'POST', { name: 'Lunch', serviceDate: today }));
        const participant = await data<Label>(await admin.request(path + '/participants', 'POST', { name: 'Closing fixture', requestId: crypto.randomUUID() }));
        await data(await officer.request(FEEDING_API + '/devices', 'POST', { label: 'Closing station', remember: false }));
        const prepared = await data<Preparation>(await officer.request(path + '/prepare', 'POST', {}));

        await owner.execute("CREATE FUNCTION fail_end_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='program_ended' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
        await owner.execute('CREATE TRIGGER fail_end_audit BEFORE INSERT ON logs FOR EACH ROW EXECUTE FUNCTION fail_end_audit()');
        expect((await admin.request(path + '/end', 'PUT')).status).toBe(500);
        expect((await data<LedgerPage>(await admin.request(path + '/logs'))).program).toEqual(ongoing);
        await owner.execute('DROP TRIGGER fail_end_audit ON logs');

        const ended = await data<Program>(await admin.request(path + '/end', 'PUT'));
        expect(ended.endedAt).not.toBeNull();
        const cutoff = Date.parse(ended.endedAt!);
        expect(ended.endsOn).toBe(programDate(new Date(cutoff), timezone));
        expect(ended.endsOn).toBe(today);
        expect(await data<Program>(await admin.request(path + '/end', 'PUT'))).toEqual(ended);
        expect(await owner.execute("SELECT target_uid FROM logs WHERE action='program_ended'")).toEqual([{ target_uid: ongoing.id }]);
        expect((await officer.request(path + '/prepare', 'POST', {})).status).toBe(400);
        const delta = await data<DeltaPage>(await officer.request(path + '/changes?after=' + prepared.checkpoint));
        expect(delta.program).toEqual(ended);
        expect(delta.changes).toEqual([]);

        const base = { capturedAt: new Date(cutoff - 1).toISOString(), offsetMinutes: 840, mealId: meal.id, enrollmentId: participant.enrollmentId };
        const scan = { ...base, kind: 'scan' as const, id: crypto.randomUUID(), publicId: participant.publicId };
        const handover = { ...base, kind: 'handover' as const, id: crypto.randomUUID(), parentId: scan.id, quantity: 2, repeatAcknowledged: false };
        const late = { ...scan, id: crypto.randomUUID(), capturedAt: ended.endedAt! };
        const posted = await Promise.all([scan, handover, late].map(event => envelope(prepared, event)));
        const accepted = await data<UploadOutcome[]>(await officer.request(path + '/events', 'POST', posted));
        expect(accepted.map(row => row.outcome)).toEqual(['accepted', 'accepted', 'held']);
        expect(accepted[2]).toMatchObject({ reason: 'Captured after the program ended' });
        expect((await data<UploadOutcome[]>(await officer.request(path + '/events', 'POST', posted.slice(0, 2)))).map(row => row.outcome)).toEqual(['already_committed', 'already_committed']);

        const report = await data<LedgerPage>(await admin.request(path + '/logs?participant=No%20match'));
        expect(report.rows).toEqual([]);
        expect(report.program).toEqual(ended);
        expect(report.totals).toEqual({ people: 1, handouts: 1, byDay: [{ serviceDate: today, people: 1, handouts: 1 }],
            byRound: [{ serviceDate: today, round: 'Lunch', handouts: 1 }], byFood: [{ name: 'Food unspecified', unit: 'package', quantity: 2 }] });
    } finally { await owner.close(); }
}, 30_000);

test('itemized offline receipts replay once and preserve original food lines when reviewed', async () => {
    const owner = await createEmbeddedAdapter({ schema: 'dovetail_feeding_food_test' });
    try {
        const credentials = createFeedingAdminFixture();
        const setup = await feedingFixture(owner, credentials);
        const app = createApp({ ...setup, database: owner, origin: 'http://localhost' });
        const admin = httpClient(app), officer = httpClient(app);
        await admin.login(credentials.username, credentials.password);
        const username = 'line-officer', today = new Date().toISOString().slice(0,10);
        await data(await admin.request('/api/accounts', 'POST', { username, password: credentials.password, role: 'member', status: 'active', subset: null }));
        await officer.login(username, credentials.password);
        const create = async (name: string): Promise<string> => FEEDING_API + '/programs/' + (await data<Program>(await admin.request(
            FEEDING_API + '/programs', 'POST', { name, timezone: 'UTC', startsOn: today, endsOn: '2099-12-31' }))).id;
        const path = await create('Food handouts'), otherPath = await create('Another program');
        const suggestion = (source: string, name: string, unit: string): Promise<FoodSuggestion> => admin.request(source + '/foods', 'POST', { name, unit }).then(data<FoodSuggestion>);
        const [rice, milk, bread, other] = [await suggestion(path, 'Rice', 'pack'), await suggestion(path, 'Milk', 'bottle'),
            await suggestion(path, 'Bread', 'pack'), await suggestion(otherPath, 'Bread', 'piece')];
        await data(await admin.request(path + '/officers', 'PUT', { username, active: true }));
        const round = await data<Meal>(await admin.request(path + '/meals', 'POST', { name: 'Lunch', serviceDate: today }));
        const participant = await data<Label>(await admin.request(path + '/participants', 'POST', { name: 'Ana Santos', requestId: crypto.randomUUID() }));
        expect((await officer.request(path + '/foods')).status).toBe(403);
        await data(await officer.request(FEEDING_API + '/devices', 'POST', { label: 'Lunch station', remember: false }));
        const prepared = await data<Preparation>(await officer.request(path + '/prepare', 'POST', {}));
        const delta = await data<DeltaPage>(await officer.request(path + '/changes?after=0&through=' + prepared.checkpoint));
        expect(delta.changes.flatMap(change => change.kind === 'food' ? [change.row.id] : [])).toEqual([rice.id, milk.id, bread.id]);
        await data(await admin.request(path + '/foods/' + milk.id, 'PUT', { active: false }));

        const base = { capturedAt: new Date().toISOString(), offsetMinutes: 0, mealId: round.id, enrollmentId: participant.enrollmentId };
        const makeScan = () => ({ ...base, kind: 'scan' as const, id: crypto.randomUUID(), publicId: participant.publicId });
        const scan = makeScan(), returnScan = makeScan(), crossProgramScan = makeScan();
        const handout = { ...base, kind: 'handover' as const, parentId: scan.id, id: crypto.randomUUID(), repeatAcknowledged: false,
            foods: [{ name: rice.name, unit: rice.unit, foodId: rice.id, quantity: 2 }, { name: milk.name, unit: milk.unit, foodId: milk.id, quantity: 1 }] };
        const extra = { ...handout, id: crypto.randomUUID(), parentId: returnScan.id, repeatAcknowledged: true,
            foods: [{ name: 'bread roll', unit: 'piece' as const, foodId: null, quantity: 2 }] };
        const invalid = { ...extra, id: crypto.randomUUID(), parentId: crossProgramScan.id,
            foods: [{ name: other.name, unit: other.unit, foodId: other.id, quantity: 1 }] };
        const first = await Promise.all([scan, handout, returnScan, extra].map(event => envelope(prepared, event)));
        async function upload(items: {id: string; ciphertext: string}[]): Promise<UploadOutcome[]> {
            return data<UploadOutcome[]>(await officer.request(path + '/events', 'POST', items));
        }
        expect((await upload(first)).map(row => row.outcome)).toEqual(['accepted','accepted','accepted','accepted']);
        expect((await upload(first)).map(row => row.outcome)).toEqual(first.map(() => 'already_committed'));
        expect((await upload(await Promise.all([crossProgramScan, invalid].map(event => envelope(prepared, event)))))[1]).toMatchObject({ outcome: 'held' });

        async function log(query = ''): Promise<LedgerPage> { return data<LedgerPage>(await admin.request(path + '/logs' + query)); }
        expect((await log()).totals).toMatchObject({ people: 1, handouts: 2, byFood: [
            { name: 'bread roll', unit: 'piece', quantity: 2 }, { name: 'Milk', unit: 'bottle', quantity: 1 }, { name: 'Rice', unit: 'pack', quantity: 2 },
        ] });
        expect((await log('?unmatched=1')).rows.map(row => row.id)).toEqual([extra.id]);
        const correction = { eventId: handout.id, decision: 'quantity', lineIndex: 0, quantity: 3, reason: 'Verified at station' };
        const matching = { eventId: extra.id, decision: 'match', lineIndex: 0, foodId: bread.id, reason: 'Same bread' };
        expect((await officer.request(path + '/reviews', 'POST', correction)).status).toBe(403);
        expect((await admin.request(path + '/reviews', 'POST', { ...correction, lineIndex: 3 })).status).toBe(400);
        expect((await admin.request(path + '/reviews', 'POST', { ...matching, foodId: other.id })).status).toBe(400);
        expect(await data<Review>(await admin.request(path + '/reviews', 'POST', correction))).toMatchObject({ lineIndex: 0, quantity: 3, reason: correction.reason, reviewer: credentials.username });
        await data(await admin.request(path + '/reviews', 'POST', matching));
        const reviewed = await log();
        expect(reviewed.totals).toMatchObject({ people: 1, handouts: 2, byFood: [
            { name: 'Bread', unit: 'piece', quantity: 2 }, { name: 'Milk', unit: 'bottle', quantity: 1 }, { name: 'Rice', unit: 'pack', quantity: 3 },
        ] });
        expect(reviewed.rows.find(row => row.id === handout.id)?.foods).toEqual(handout.foods);
        expect(reviewed.rows.find(row => row.id === extra.id)?.foods).toEqual(extra.foods);
        expect((await log('?unmatched=1')).rows).toEqual([]);
    } finally { await owner.close(); }
}, 30_000);
