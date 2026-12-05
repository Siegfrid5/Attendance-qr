// Post and upload routes preserve revision/authority checks inside the existing services.
import type { createHttpApp } from '../../core/lib/http.ts';
import type { Runtime, ServerEnv } from '../runtime.ts';
import { services, resolveSession, actorContext, send, body } from '../runtime.ts';
export function registerPosts(app: InstanceType<typeof createHttpApp<ServerEnv>>, r: Pick<Runtime, 'config' | 'origin' | 'registry'>): void {
    app.get('/api/modules/:module/posts', async (c) => { const module = r.registry.get(c.req.param('module')); const s = await resolveSession(c, r, !!module.publicRead); return send(c, await services(c).posts.list(actorContext(s), module.id, { offset: Number(c.req.query('offset') ?? 0), limit: Number(c.req.query('limit') ?? 50), includeDeleted: c.req.query('includeDeleted') === 'true' })); });
    app.post('/api/modules/:module/posts', async (c) => { const s = await resolveSession(c, r); return send(c, await services(c).posts.create(actorContext(s), c.req.param('module'), await body(c, r, false, 'post')), 201); });
    app.get('/api/posts/:uid', async (c) => { const s = await resolveSession(c, r, true); return send(c, await services(c).posts.get(actorContext(s), c.req.param('uid'), { includeDeleted: c.req.query('includeDeleted') === 'true' })); });
    app.patch('/api/posts/:uid', async (c) => { const s = await resolveSession(c, r), v = await body(c, r, false, 'post-update'); return send(c, await services(c).posts.update(actorContext(s), c.req.param('uid'), v.expectedRevision, v.input)); });
    app.delete('/api/posts/:uid', async (c) => { const s = await resolveSession(c, r), v = await body(c, r, false, 'revision'); return send(c, await services(c).posts.delete(actorContext(s), c.req.param('uid'), v.expectedRevision)); });
    app.post('/api/posts/:uid/restore', async (c) => { const s = await resolveSession(c, r), v = await body(c, r, false, 'revision'); return send(c, await services(c).posts.restore(actorContext(s), c.req.param('uid'), v.expectedRevision)); });
    app.get('/api/posts/:uid/versions', async (c) => { const s = await resolveSession(c, r); return send(c, await services(c).posts.versions(actorContext(s), c.req.param('uid'))); });
    app.post('/api/posts/:uid/versions/:version/restore', async (c) => { const s = await resolveSession(c, r), v = await body(c, r, false, 'revision'); return send(c, await services(c).posts.restoreVersion(actorContext(s), c.req.param('uid'), v.expectedRevision, c.req.param('version'))); });
    app.get('/api/posts/:uid/download', async (c) => { const s = await resolveSession(c, r, true); return send(c, { url: await services(c).posts.download(actorContext(s), c.req.param('uid')) }); });
    app.get('/api/posts/:uid/versions/:version/download', async (c) => { const s = await resolveSession(c, r); return send(c, { url: await services(c).posts.downloadVersion(actorContext(s), c.req.param('uid'), c.req.param('version')) }); });
    app.post('/api/uploads/prepare', async (c) => { const s = await resolveSession(c, r); return send(c, await services(c).uploads.prepare(actorContext(s), await body(c, r, false, 'upload')), 201); });
    app.post('/api/uploads/:id/complete', async (c) => { const s = await resolveSession(c, r), v = await body(c, r, false, 'upload-complete'); return send(c, await services(c).uploads.complete(actorContext(s), c.req.param('id'), v.mime)); });
}
