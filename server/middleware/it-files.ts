// IT receives revocable application handles; provider URLs remain inside the backend.
import type { StorageAdapter, UploadCapability } from '../../adapters/storage/storage.interface.ts';
import type { SessionMetadata } from '../../core/session/session-manager.ts';
import type { SessionConfig, ItFileCapability } from '../../core/lib/validate.ts';
import type { Runtime, ServerEnv } from '../runtime.ts';
import type { createHttpApp } from '../../core/lib/http.ts';
import { requireIt, actorContext } from '../runtime.ts';
import { signCapability, verifyCapability } from '../../core/lib/capabilities.ts';
import { csrfKey, csrfToken } from '../../core/session/tokens.ts';
import { readOverwatchPolicy } from '../../core/auth/overwatch-policy.ts';
import { assertItAuthority } from '../../core/auth/it-authority.ts';
import { validateItFileCapability } from '../../core/lib/validate.ts';
import { AuthorizationError, StorageError, HttpInputError } from '../../core/errors/index.ts';
import { timedUpload } from './upload.ts';
import { UPLOAD_PROVIDER_WINDOW_MS } from '../../core/storage/uploads.ts';

const DOMAIN = 'dovetail:it-file:v1';
const CAPABILITY_MS = 300000;
const IT_UPLOAD_CEILING = 4 * 1024 * 1024;
const PROVIDER_EXPIRY_MARGIN_MS = 60000;
export interface ItFileSubject { readonly session: SessionMetadata; readonly token: string | null; }
export function checkedItStorage(storage: StorageAdapter, subject: () => ItFileSubject | null, secret: string, origin: string, transport: SessionConfig['transport']): StorageAdapter {
  async function issue(operation: ItFileCapability['operation'], key: string, expiresAt: Date): Promise<string> {
    try {
      const current = subject();
      if (!current?.session.installationId || !current.session.audience || !current.session.authorityEpoch) throw new StorageError('IT file session unavailable');
      const capability: ItFileCapability = { operation, key, installationId: current.session.installationId, audience: current.session.audience,
        epoch: current.session.authorityEpoch, sessionId: current.session.id, operatorRef: current.session.operatorRef,
        expires: Math.min(expiresAt.getTime(), Date.now() + CAPABILITY_MS) };
      return origin + '/api/overwatch/files?cap=' + await signCapability(secret, DOMAIN, capability);
    } catch (error) { throw error; }
  }
  return { ...storage,
    async maximumUploadBytes(): Promise<number> {
      try { const maximum = await storage.maximumUploadBytes(); return subject() ? Math.min(maximum, IT_UPLOAD_CEILING) : maximum; }
      catch (error) { throw error; }
    },
    async signDownload(key, expiresAt): Promise<string> {
      try { return subject() ? await issue('download', key, expiresAt) : await storage.signDownload(key, expiresAt); }
      catch (error) { throw error; }
    },
    async signUpload(key, expiresAt): Promise<UploadCapability> {
      try {
        const current = subject();
        if (!current) return await storage.signUpload(key, expiresAt);
        const headers: Record<string, string> = transport === 'cookie' ? { 'x-csrf-token': await csrfToken(await csrfKey(secret), current.session.id) } :
          { authorization: 'Bearer ' + current.token };
        return { url: await issue('upload', key, expiresAt), method: 'PUT', headers,
          expiresAt: new Date(Math.min(expiresAt.getTime(), Date.now() + CAPABILITY_MS)).toISOString() };
      } catch (error) { throw error; }
    },
  };
}

async function bytes(request: Request, maximum: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = request.body?.getReader();
  if (!reader) throw new HttpInputError('Upload body required', 400);
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.length;
      if (total > maximum) throw new HttpInputError('IT upload exceeds the proxy ceiling', 413);
      parts.push(part.value);
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.length; }
    return result;
  } catch (error) { throw error; }
  finally { await reader.cancel(); }
}

async function transfer(storage: StorageAdapter, request: Request): Promise<Response> {
  try {
    if ('handle' in storage && typeof storage.handle === 'function') return await storage.handle(request);
    return await fetch(request, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  } catch { throw new StorageError('Private provider transfer failed'); }
}

export function registerItFiles(app: InstanceType<typeof createHttpApp<ServerEnv>>, r: Runtime): void {
  app.on(['GET', 'PUT'], '/api/overwatch/files', async function itFile(c): Promise<Response> {
    // Binary transfers can outlive a browser login/logout; they must never replace its cookie.
    c.set('suppressSessionCookies', true);
    try {
      const resolved = await requireIt(c, r), context = actorContext(resolved);
      const cap = validateItFileCapability(await verifyCapability<unknown>(r.sessionSecret, DOMAIN, c.req.query('cap') ?? ''));
      async function currentAuthority(): Promise<void> {
        try {
          await r.database.transaction(async function validate(tx): Promise<void> {
            await assertItAuthority(tx, context.actorUid!, context.sessionId, context.operatorRef);
            const policy = await readOverwatchPolicy(tx);
            if (cap.expires <= Date.now() || cap.expires > Date.now() + CAPABILITY_MS || cap.sessionId !== context.sessionId ||
                cap.operatorRef !== (context.operatorRef ?? null) || cap.installationId !== policy.installationId ||
                cap.audience !== policy.managementAudience || cap.epoch !== policy.authorityEpoch)
              throw new AuthorizationError('DENY_PROTECTED_IT');
          });
        } catch (error) { throw error; }
      }
      await currentAuthority();
      await c.get('services').logger.record({ kind: 'it_action', actorRole: 'IT', actorUid: context.actorUid,
        action: 'it_file_access_granted', module: 'storage', outcome: 'success', sessionId: context.sessionId, ip: context.ip });
      if (cap.operation === 'upload' && c.req.method === 'PUT') {
        const [intent] = await r.database.execute<{ ceiling: string }>("SELECT ceiling::text AS ceiling FROM storage_objects WHERE staging_key=$1 AND state='pending' AND it_session_id=$2 AND it_authority_epoch=$3", [cap.key, cap.sessionId, cap.epoch]);
        const ceiling = Number(intent?.ceiling);
        if (!Number.isSafeInteger(ceiling) || ceiling < 1) throw new AuthorizationError('DENY_PROTECTED_IT');
        const timed = timedUpload(c.req.raw, r.config.http.uploadTimeoutMs);
        let content: Uint8Array<ArrayBuffer>;
        try { content = await bytes(timed.request, Math.min(ceiling, IT_UPLOAD_CEILING, await r.storage.maximumUploadBytes())); }
        finally { timed.close(); }
        await currentAuthority();
        // Supabase signs two-hour provider grants; only the checked five-minute handle reaches the browser.
        const provider = await r.storage.signUpload(cap.key, new Date(Date.now() + UPLOAD_PROVIDER_WINDOW_MS));
        const providerExpiry = Date.parse(provider.expiresAt);
        if (!Number.isSafeInteger(providerExpiry) || providerExpiry <= Date.now() || providerExpiry > Date.now() + UPLOAD_PROVIDER_WINDOW_MS)
          throw new StorageError('Invalid private provider expiry');
        await r.database.transaction(async function reserveProviderWindow(tx): Promise<void> {
          try {
            await assertItAuthority(tx, context.actorUid!, context.sessionId, context.operatorRef);
            const rows = await tx.execute(`UPDATE storage_objects SET capability_expires_at=GREATEST(capability_expires_at,$2::timestamptz)
              WHERE staging_key=$1 AND state='pending' AND actor_uid=$3 AND it_session_id=$4 AND it_authority_epoch=$5 AND it_installation_id=$6
              RETURNING id`, [cap.key, new Date(providerExpiry + PROVIDER_EXPIRY_MARGIN_MS).toISOString(), context.actorUid, cap.sessionId, cap.epoch, cap.installationId]);
            if (rows.length !== 1) throw new AuthorizationError('DENY_PROTECTED_IT');
          } catch (error) { throw error; }
        });
        const response = await transfer(r.storage, new Request(provider.url, { method: provider.method,
          headers: { ...provider.headers, 'content-type': c.req.header('content-type') ?? 'application/octet-stream' }, body: content }));
        if (!response.ok) throw new StorageError('Private upload failed');
        await response.body?.cancel();
        await currentAuthority();
        return new Response(null, { status: 201, headers: { 'cache-control': 'no-store' } });
      }
      if (cap.operation !== 'download' || c.req.method !== 'GET') throw new AuthorizationError('DENY_PROTECTED_IT');
      const providerUrl = await r.storage.signDownload(cap.key, new Date(cap.expires));
      const response = await transfer(r.storage, new Request(providerUrl));
      if (!response.ok || !response.body) throw new StorageError('Private download unavailable');
      const reader = response.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller): Promise<void> {
          try {
            const next = await reader.read();
            // A provider read may pause across cutover; authorize the bytes after that wait.
            await currentAuthority();
            if (next.done) controller.close(); else controller.enqueue(next.value);
          } catch (error) { await reader.cancel(); controller.error(error); }
        },
        async cancel(): Promise<void> { try { await reader.cancel(); } catch (error) { throw error; } },
      });
      return new Response(body, { headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment',
        'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
    } catch (error) { throw error; }
  });
}
