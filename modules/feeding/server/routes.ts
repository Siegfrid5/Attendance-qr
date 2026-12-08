import { body, send, services } from '../../../server/runtime.ts';
import type { ServerModule } from '../../../server/modules.ts';
import { id } from './validation.ts';
import { authorizeFeeding, feedingRequest, parse } from './access.ts';
import { applyRecovery, ledger, previewRecovery, reviewHandover, uploadEvents } from './events.ts';
import { browserHash, changes, deviceEnrollment, deviceStatuses, prepare, reportStatus, revokeDevice } from './devices.ts';
import { addFood, listFoods, setFoodActive } from './foods.ts';
import { assignOfficer, createMeal, createProgram, endProgram, listMeals, listOfficers, listParticipants, listPrograms, officerToSuspend, registerParticipant, setupStatus } from './programs.ts';
import { acknowledgeLabelDownload, printSelected } from './print.ts';

export const feedingRoutes: ServerModule = {
    id: 'feeding',
    register(app, runtime): void {
        app.get('/programs', async c => send(c, await listPrograms(feedingRequest(c, runtime))));
        app.post('/programs', async c => send(c, await createProgram(feedingRequest(c, runtime), await body(c, runtime)), 201));
        app.put('/programs/:programId/end', async c => send(c, await endProgram(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.get('/programs/:programId/setup', async c => send(c, await setupStatus(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.get('/programs/:programId/foods', async c => send(c, await listFoods(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.post('/programs/:programId/foods', async c => send(c, await addFood(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await body(c, runtime)), 201));
        app.put('/programs/:programId/foods/:foodId', async c => send(c, await setFoodActive(feedingRequest(c, runtime), parse(id, c.req.param('programId')), parse(id, c.req.param('foodId')), await body(c, runtime))));
        app.get('/programs/:programId/meals', async c => send(c, await listMeals(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.post('/programs/:programId/meals', async c => send(c, await createMeal(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await body(c, runtime)), 201));
        app.get('/programs/:programId/officers', async c => send(c, await listOfficers(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.put('/programs/:programId/officers', async c => send(c, await assignOfficer(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await body(c, runtime))));
        app.get('/officers', async c => {
            const request = feedingRequest(c, runtime);
            const actor = await runtime.database.transaction(tx => authorizeFeeding(tx, request, 'view', 'admin'));
            const accounts = await services(c).accounts.list(actor.uid, {}, request.context);
            return send(c, accounts.filter(account => account.role === 'member').map(account => ({ username: account.username, active: account.status === 'active' })));
        });
        app.post('/officers/suspend', async c => {
            const request = feedingRequest(c, runtime);
            const uid = await officerToSuspend(request, await body(c, runtime));
            const suspended = await services(c).accounts.update(request.context.actorUid!, uid, { status: 'suspended' }, request.context);
            return send(c, { username: suspended.username });
        });
        app.get('/programs/:programId/participants', async c => send(c, await listParticipants(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.post('/programs/:programId/participants', async c => send(c, await registerParticipant(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await body(c, runtime)), 201));
        app.post('/programs/:programId/print', async c => {
            const { bytes, kind } = await printSelected(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await body(c, runtime));
            return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="feeding-' + kind + '.pdf"', 'cache-control': 'private, no-store' } });
        });
        app.put('/programs/:programId/labels-downloaded', async c => send(c, await acknowledgeLabelDownload(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.post('/devices', async c => send(c, await deviceEnrollment(c, feedingRequest(c, runtime), await body(c, runtime))));
        app.get('/programs/:programId/devices', async c => send(c, await deviceStatuses(feedingRequest(c, runtime), parse(id, c.req.param('programId')))));
        app.delete('/programs/:programId/devices/:deviceId', async c => send(c, await revokeDevice(feedingRequest(c, runtime), parse(id, c.req.param('programId')), parse(id, c.req.param('deviceId')))));
        app.post('/programs/:programId/prepare', async c => send(c, await prepare(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await browserHash(c, runtime))));
        app.get('/programs/:programId/changes', async c => send(c, await changes(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await browserHash(c, runtime), c.req.query('after') ?? '0', c.req.query('through'))));
        app.post('/programs/:programId/status', async c => send(c, await reportStatus(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await browserHash(c, runtime), await body(c, runtime))));
        app.post('/programs/:programId/events', async c => send(c, await uploadEvents(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await browserHash(c, runtime), await body(c, runtime))));
        app.get('/programs/:programId/logs', async c => send(c, await ledger(feedingRequest(c, runtime), parse(id, c.req.param('programId')), c.req.query())));
        app.post('/programs/:programId/reviews', async c => send(c, await reviewHandover(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await body(c, runtime)), 201));
        app.post('/programs/:programId/recovery/preview', async c => send(c, await previewRecovery(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await browserHash(c, runtime), await body(c, runtime))));
        app.post('/programs/:programId/recovery/apply', async c => send(c, await applyRecovery(feedingRequest(c, runtime), parse(id, c.req.param('programId')), await browserHash(c, runtime), await body(c, runtime))));
    },
};
