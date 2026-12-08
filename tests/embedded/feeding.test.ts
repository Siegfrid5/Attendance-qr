import { expect, test } from 'bun:test';
import { CompactEncrypt, importJWK } from 'jose';
import { PDFDocument } from 'pdf-lib';
import { createApp } from '../../server/app.ts';
import { createEmbeddedAdapter } from '../helpers/embedded.ts';
import { createFeedingAdminFixture, feedingFixture } from '../helpers/feeding.ts';
import { httpClient } from '../helpers/phase5.ts';
import { FEEDING_API, readPublicId } from '../../modules/feeding/client/contracts.ts';
import type { DeltaPage, DeviceStatus, EventInput, Label, LedgerPage, Meal, Preparation, Program, RecoveryPreview, UploadOutcome } from '../../modules/feeding/client/contracts.ts';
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
        expect(initialLog.totals).toEqual({ people: 1, byDay: [{ serviceDate: today, people: 1 }], byMeal: [{ serviceDate: today, meal: 'Lunch', packages: 1 }] });
        expect(initialLog.rows.find(row => row.id === handover.id)?.officer).toBe('station-officer');

        await otherPhone.login('station-officer', feedingAdmin.password);
        await data(await otherPhone.request(FEEDING_API + '/devices','POST',{ label: 'Second phone', remember: false }));
        const secondReady = await data<Preparation>(await otherPhone.request(path + '/prepare','POST',{}));
        const secondScan = { ...scan, id: crypto.randomUUID() };
        const repeat = { ...handover, id: crypto.randomUUID(), parentId: secondScan.id };
        await data(await otherPhone.request(path + '/events','POST',await Promise.all([secondScan, repeat].map(row => envelope(secondReady, row)))));
        const repeated = await data<LedgerPage>(await peer.request(path + '/logs'));
        expect(repeated.rows.filter(row => row.needsReview)).toHaveLength(2);
        expect(repeated.totals.byMeal[0].packages).toBe(2);
        await data(await peer.request(path + '/reviews','POST',{ eventId: repeat.id, decision: 'void', reason: 'Fixture duplicate entry' }));
        expect((await data<LedgerPage>(await peer.request(path + '/logs'))).totals.byMeal[0].packages).toBe(1);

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
        expect(final.totals).toEqual({ people: 1, byDay: [{ serviceDate: '2025-01-01', people: 1 }, { serviceDate: today, people: 1 }],
            byMeal: [{ serviceDate: '2025-01-01', meal: 'Lunch', packages: 1 }, { serviceDate: today, meal: 'Lunch', packages: 1 }] });
        expect(final.rows.find(row => row.id === lateHandover.id)).toMatchObject({ recoveredBy: 'second-admin', officer: 'station-officer', clockWarning: true });
        expect((await recoveringAdmin.request(FEEDING_API + '/devices','POST',{ label: 'Review laptop', remember: true })).status).toBe(403);
        const laptop = await data<{ deviceId: string }>(await admin.request(FEEDING_API + '/devices','POST',{ label: 'Review laptop', remember: true }));
        const devices = await data<DeviceStatus[]>(await peer.request(path + '/devices'));
        expect(devices.find(row => row.deviceId === laptop.deviceId)).toMatchObject({ label: 'Review laptop', staff: feedingAdmin.username, pending: null });
        await data(await peer.request(path + '/devices/' + laptop.deviceId,'DELETE',{}));
        expect((await renew(admin)).status).toBe(401);
    } finally { await owner.close(); }
}, 30_000);
