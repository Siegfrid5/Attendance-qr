import { expect } from 'bun:test';
import type { Database } from '../../core/lib/db.ts';
import { publicApiSchemas } from '../../core/lib/validate.ts';
import { phase5Fixture, httpClient, IT, password, itCredentials, totp } from '../../tests/helpers/phase5.ts';
import { withRuntimeDatabase } from '../../tests/helpers/runtime.ts';
import { createApp } from '../../server/app.ts';

export async function runOverwatchApiContract(owner: Database): Promise<void> {
  try {
    const fixture = await phase5Fixture(owner);
    await withRuntimeDatabase(owner, async function responses(runtime): Promise<void> {
      try {
        const it = httpClient(createApp({ database: runtime, ...fixture }));
        publicApiSchemas.csrf.parse(await (await it.request('/api/auth/csrf')).json());
        publicApiSchemas.session.parse((await it.login('IT', password, itCredentials.loginPath + '/session', { secret: itCredentials.loginSecret, totp: await totp(owner) })).payload);
        for (const [path, schema] of [['/api/auth/session', publicApiSchemas.session], ['/api/accounts', publicApiSchemas.accounts], ['/api/accounts/' + IT, publicApiSchemas.account],
          ['/api/modules', publicApiSchemas.modules], ['/api/ui/page?path=/news', publicApiSchemas.page], ['/api/overwatch/modules', publicApiSchemas.overwatchModules],
          ['/api/overwatch/storage', publicApiSchemas.storage], ['/api/overwatch/cleanup', publicApiSchemas.cleanup]] as const)
          expect(schema.safeParse(await (await it.request(path)).json()).success).toBe(true);
        const created = publicApiSchemas.post.parse(await (await it.request('/api/modules/news/posts', 'POST', { dataType: 'string', data: 'schema fixture', visibility: 'owner' })).json()).data;
        const updated = publicApiSchemas.post.parse(await (await it.request('/api/posts/' + created.uid, 'PATCH', { expectedRevision: created.revision, input: { dataType: 'string', data: 'changed', visibility: 'owner' } })).json()).data;
        publicApiSchemas.posts.parse(await (await it.request('/api/modules/news/posts')).json());
        publicApiSchemas.versions.parse(await (await it.request('/api/posts/' + created.uid + '/versions')).json());
        const deleted = publicApiSchemas.post.parse(await (await it.request('/api/posts/' + created.uid, 'DELETE', { expectedRevision: updated.revision })).json()).data;
        expect(deleted.deletedAt).not.toBeNull();
        const cleanup = publicApiSchemas.cleanupPreview.parse(await (await it.request('/api/overwatch/cleanup/preview', 'POST', { selection: { posts: [created.uid] } })).json()).data;
        publicApiSchemas.cleanupConfirm.parse(await (await it.request('/api/overwatch/cleanup/confirm', 'POST', { confirmation: cleanup.confirmation })).json());
        publicApiSchemas.logs.parse(await (await it.request('/api/overwatch/logs')).json());
        publicApiSchemas.error.parse(await (await it.request('/api/posts/absent')).json());
        publicApiSchemas.logout.parse(await (await it.request('/api/auth/logout', 'POST')).json());
      } catch (error) { throw error; }
    });
  } catch (error) { throw error; }
}
