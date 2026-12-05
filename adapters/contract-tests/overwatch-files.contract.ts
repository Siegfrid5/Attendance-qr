import { expect } from 'bun:test';
import type { Database } from '../../core/lib/db.ts';
import { publicApiSchemas } from '../../core/lib/validate.ts';
import { phase5Fixture, httpClient, IT, password, secret, itCredentials, totp } from '../../tests/helpers/phase5.ts';
import { png } from '../../tests/helpers/phase4.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { createApp } from '../../server/app.ts';
import { createRuntime } from '../../server/runtime.ts';
import { readOverwatchPolicy } from '../../core/auth/overwatch-policy.ts';
import { changeOverwatchMode } from '../../scripts/overwatch-mode.ts';
import { csrfKey, csrfToken } from '../../core/session/tokens.ts';

export async function runItFilesContract(owner: Database): Promise<void> {
  try {
    const fixture = await phase5Fixture(owner);
    let providerWrites = 0, delayDownload = false;
    const downloadStarted = Promise.withResolvers<void>(), releaseDownload = Promise.withResolvers<void>();
    const storage = { ...fixture.storage,
      async signUpload(key: string, expiresAt: Date): Promise<import('../storage/storage.interface.ts').UploadCapability> {
        try {
          expect(expiresAt.getTime() - Date.now()).toBeGreaterThanOrEqual(7200000);
          return await fixture.storage.signUpload(key, expiresAt);
        } catch (error) { throw error; }
      },
      async handle(request: Request): Promise<Response> {
      try {
        const key = new URL(request.url).pathname.slice(1);
        if (request.method === 'PUT') { fixture.objects.set(key, new Uint8Array(await request.arrayBuffer())); providerWrites++; return new Response(null, { status: 201 }); }
        const content = fixture.objects.get(key);
        if (content && delayDownload) return new Response(new ReadableStream<Uint8Array>({ async start(controller): Promise<void> {
          try { downloadStarted.resolve(); await releaseDownload.promise; controller.enqueue(new Uint8Array(content)); controller.close(); }
          catch (error) { controller.error(error); }
        } }));
        return content ? new Response(new Uint8Array(content)) : new Response(null, { status: 404 });
      } catch (error) { throw error; }
    } };
    await withRuntimeDatabase(owner, async function fileScope(runtime): Promise<void> {
      try {
        const app = createApp({ database: runtime, ...fixture, storage }), it = httpClient(app);
        expect((await it.login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: await totp(owner) })).response.status).toBe(200);
        async function prepare(): Promise<ReturnType<typeof publicApiSchemas.upload.parse>['data']> {
          try { return publicApiSchemas.upload.parse(await (await it.request('/api/uploads/prepare', 'POST', { module: 'news', input: { dataType: 'image', visibility: 'owner' } })).json()).data; }
          catch (error) { throw error; }
        }
        function cookie(): string { return 'dovetail_session=' + it.cookies.get('dovetail_session'); }
        const first = await prepare();
        expect(new URL(first.capability.url).pathname).toBe('/api/overwatch/files');
        expect(first.capability.url).not.toContain('example.test');
        const uploaded = await app.fetch(new Request(first.capability.url, { method: 'PUT', headers: { ...first.capability.headers, cookie: cookie(), origin: fixture.origin }, body: png }));
        expect(uploaded.status).toBe(201);
        expect(uploaded.headers.getSetCookie()).toEqual([]);
        expect(providerWrites).toBe(1);
        const oversized = await prepare();
        expect((await app.fetch(new Request(oversized.capability.url, { method: 'PUT', headers: { ...oversized.capability.headers, cookie: cookie(), origin: fixture.origin }, body: new Uint8Array(1025) }))).status).toBe(413);
        expect(providerWrites).toBe(1);
        const attached = publicApiSchemas.post.parse(await (await it.request('/api/uploads/' + first.id + '/complete', 'POST', {})).json()).data;
        const download = publicApiSchemas.download.parse(await (await it.request('/api/posts/' + attached.uid + '/download')).json()).data.url;
        const received = await app.fetch(new Request(download, { headers: { cookie: cookie() } }));
        expect(received.status).toBe(200);
        expect(received.headers.getSetCookie()).toEqual([]);
        expect(new Uint8Array(await received.arrayBuffer())).toEqual(png);
        const second = await prepare(), policy = await readOverwatchPolicy(owner);
        const selected = publicApiSchemas.post.parse(await (await it.request('/api/modules/news/posts', 'POST', { dataType: 'string', data: 'purge target', visibility: 'owner' })).json()).data;
        await it.request('/api/posts/' + selected.uid, 'DELETE', { expectedRevision: selected.revision });
        const cleanup = publicApiSchemas.cleanupPreview.parse(await (await it.request('/api/overwatch/cleanup/preview', 'POST', { selection: { posts: [selected.uid] } })).json()).data;
        const preview = await changeOverwatchMode(owner, fixture.config, secret, { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'local' });
        if (preview.apply) throw new Error('Expected preview');
        await changeOverwatchMode(owner, fixture.config, secret, { installationId: policy.installationId, expectedEpoch: policy.authorityEpoch, mode: 'local', apply: true, confirmation: preview.confirmation });
        const [seat] = await owner.execute<{ hash: string }>('SELECT password_hash AS hash FROM accounts WHERE uid=$1', [IT]);
        const session = await createRuntime({ database: runtime, ...fixture }).forRequest('127.0.0.1').sessions.issueAuthenticated({ accountUid: IT, verifiedPasswordHash: seat.hash, channel: 'overwatch' });
        it.cookies.set('dovetail_session', session.token); it.setCsrf(await csrfToken(await csrfKey(secret), session.session.id));
        expect((await app.fetch(new Request(download, { headers: { cookie: cookie() } }))).status).toBe(403);
        expect((await app.fetch(new Request(second.capability.url, { method: 'PUT', headers: { ...second.capability.headers, cookie: cookie(), origin: fixture.origin }, body: png }))).status).toBe(403);
        expect(providerWrites).toBe(1);
        expect((await it.request('/api/uploads/' + second.id + '/complete', 'POST', {})).status).toBe(400);
        expect((await it.request('/api/overwatch/cleanup/confirm', 'POST', { confirmation: cleanup.confirmation })).status).toBe(409);
        expect(await owner.execute('SELECT uid FROM posts WHERE uid=$1', [selected.uid])).toHaveLength(1);
        delayDownload = true;
        const currentDownload = publicApiSchemas.download.parse(await (await it.request('/api/posts/' + attached.uid + '/download')).json()).data.url;
        const stream = await app.fetch(new Request(currentDownload, { headers: { cookie: cookie() } }));
        const streamRejected = stream.arrayBuffer().then(function leaked(): boolean { return false; }, function denied(): boolean { return true; });
        await downloadStarted.promise;
        const third = await prepare(), started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
        const body = new ReadableStream<Uint8Array>({ async pull(controller): Promise<void> {
          try { started.resolve(); await release.promise; controller.enqueue(png); controller.close(); }
          catch (error) { controller.error(error); }
        } }, { highWaterMark: 0 });
        const pending = Promise.resolve(app.fetch(new Request(third.capability.url, { method: 'PUT', headers: { ...third.capability.headers, cookie: cookie(), origin: fixture.origin }, body })));
        const oldCookie = cookie();
        try {
          await started.promise;
          const current = await readOverwatchPolicy(owner), intent = { installationId: current.installationId, expectedEpoch: current.authorityEpoch, mode: 'local' } as const;
          const next = await changeOverwatchMode(owner, fixture.config, secret, intent);
          if (next.apply) throw new Error('Expected preview');
          await changeOverwatchMode(owner, fixture.config, secret, { ...intent, apply: true, confirmation: next.confirmation });
          const replacement = await createRuntime({ database: runtime, ...fixture }).forRequest(null).sessions.issueAuthenticated({ accountUid: IT, verifiedPasswordHash: seat.hash, channel: 'overwatch', replaceToken: session.token });
          it.cookies.set('dovetail_session', replacement.token);
          release.resolve();
          releaseDownload.resolve();
          const lateResponse = await pending;
          expect(lateResponse.status).toBe(403);
          expect(lateResponse.headers.getSetCookie()).toEqual([]);
          const invalidResponse = await app.fetch(new Request(currentDownload, { headers: { cookie: oldCookie } }));
          expect(invalidResponse.status).toBe(401);
          expect(invalidResponse.headers.getSetCookie()).toEqual([]);
          expect((await (await it.request('/api/auth/session')).json()).data.actor.uid).toBe(IT);
          expect(await streamRejected).toBe(true);
          expect(providerWrites).toBe(1);
        } finally { release.resolve(); releaseDownload.resolve(); await pending; await streamRejected; }
      } catch (error) { throw error; }
    });
  } catch (error) { throw error; }
}
