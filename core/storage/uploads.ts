// Upload intents reserve worst-case physical space before minting bearer capabilities.
export const UPLOAD_PROVIDER_WINDOW_MS = 7260000;
import type { Database, SqlExecutor } from '../lib/db.ts';
import type { DovetailConfig } from '../lib/validate.ts';
import type { ModuleRegistry } from '../modules/registry.ts';
import type { ActorContext } from '../posts/authority.ts';
import type { PostInput } from '../posts/content.ts';
import type { PostService } from '../posts/post.service.ts';
import type { StorageAdapter } from '../../adapters/storage/storage.interface.ts';
import { loadActor, checkAccess } from '../posts/authority.ts';
import { readPost, postResource, requireRevision } from '../posts/post.service.ts';
import { inspectContent, validateContent } from '../posts/content.ts';
import { resolveLimits, validateConfig } from '../lib/validate.ts';
import { createLogger } from '../logging/logger.ts';
import { StorageError, StorageQuotaError, InputValidationError } from '../errors/index.ts';
import { readOverwatchPolicy } from '../auth/overwatch-policy.ts';
import { checkUploadAuthority } from './upload-authority.ts';
import type { UploadAuthority } from './upload-authority.ts';
export interface UploadIntent {
    module: string;
    input: PostInput;
    targetUid?: string;
    expectedRevision?: string;
}
export interface UploadRecord extends UploadAuthority {
    id: string;
    actorUid: string;
    module: string;
    intent: 'create' | 'update';
    targetUid: string | null;
    expectedRevision: string | null;
    dataType: PostInput['dataType'];
    visibility: PostInput['visibility'];
    stagingKey: string;
    finalKey: string;
    state: string;
    ceiling: string;
    actualBytes: string | null;
    mimeType: string | null;
    sha256: string | null;
    capabilityExpiresAt: string;
    attachedPost: string | null;
}
const fields = 'it_installation_id AS "itInstallationId",it_audience AS "itAudience",it_authority_epoch::text AS "itAuthorityEpoch",it_session_id AS "itSessionId",id,actor_uid AS "actorUid",module,intent,target_uid AS "targetUid",expected_revision AS "expectedRevision",data_type AS "dataType",visibility,staging_key AS "stagingKey",final_key AS "finalKey",state,ceiling::text AS ceiling,actual_bytes::text AS "actualBytes",mime_type AS "mimeType",sha256,capability_expires_at::text AS "capabilityExpiresAt",attached_post AS "attachedPost"';
export async function storageLock(tx: SqlExecutor) { await tx.execute("SELECT pg_advisory_xact_lock(hashtext(current_schema()),hashtext('dovetail storage reservations'))"); }
export function createUploadService({ database, config, registry, storage, posts, now = () => new Date() }: {
    database: Database;
    config: DovetailConfig;
    registry: ModuleRegistry;
    storage: StorageAdapter;
    posts: PostService;
    now?: () => Date;
}) {
    config = validateConfig(config);
    const limits = resolveLimits(config.limits);
    async function intentAuthority(tx: SqlExecutor, context: ActorContext, intent: UploadIntent) {
        const actor = await loadActor(tx, context, true), module = registry.get(intent.module);
        if (intent.targetUid) {
            const post = await readPost(tx, intent.targetUid);
            if (post.module !== module.id || post.deletedAt)
                throw new InputValidationError('Invalid upload target');
            await checkAccess(tx, context, actor, module, 'update', config, postResource(post));
            requireRevision(post, intent.expectedRevision!);
        }
        else {
            if (intent.expectedRevision !== undefined)
                throw new InputValidationError('Create upload cannot have expectedRevision');
            await checkAccess(tx, context, actor, module, 'create', config);
        }
        await validateContent(module, { ...intent.input, uploadId: 'pending' });
        if (!['image', 'pdf', 'office-file'].includes(intent.input.dataType))
            throw new InputValidationError('Upload requires a binary data type');
        return actor;
    }
    return {
        async prepare(context: ActorContext, intent: UploadIntent) {
            await database.transaction(tx => intentAuthority(tx, context, intent));
            const ceiling = await storage.maximumUploadBytes(), id = crypto.randomUUID(), stagingKey = 'staging/' + crypto.randomUUID(), finalKey = 'files/' + crypto.randomUUID();
            if (!Number.isSafeInteger(ceiling) || ceiling < 1)
                throw new StorageError('A finite enforced storage ceiling is required');
            // Include a minute of safety after the provider's two-hour capability lifetime.
            const expires = new Date(now().getTime() + UPLOAD_PROVIDER_WINDOW_MS);
            await database.transaction(async (tx) => {
                const actor = await intentAuthority(tx, context, intent);
                const policy = actor?.role === 'IT' ? await readOverwatchPolicy(tx) : null;
                await storageLock(tx);
                const [usage] = await tx.execute<{
                    bytes: string;
                    unknown: string;
                }>("SELECT COALESCE(sum(charged_bytes),0)::text AS bytes,count(*) FILTER(WHERE state='unreconciled' OR charged_bytes IS NULL)::text AS unknown FROM storage_objects WHERE state<>'deleted'");
                if (usage.unknown !== '0')
                    throw new StorageQuotaError('Legacy file accounting must be reconciled before new uploads');
                if (limits.storage.quotaBytes !== null && BigInt(usage.bytes) + 2n * BigInt(ceiling) > BigInt(limits.storage.quotaBytes))
                    throw new StorageQuotaError('Storage quota exhausted');
                await tx.execute("INSERT INTO storage_objects(id,actor_uid,module,intent,target_uid,expected_revision,data_type,visibility,staging_key,final_key,state,ceiling,charged_bytes,capability_expires_at,it_installation_id,it_audience,it_authority_epoch,it_session_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12,$13,$14,$15,$16,$17)", [id, context.actorUid, intent.module, intent.targetUid ? 'update' : 'create', intent.targetUid ?? null, intent.expectedRevision ?? null, intent.input.dataType, intent.input.visibility, stagingKey, finalKey, String(ceiling), String(2n * BigInt(ceiling)), expires.toISOString(),policy?.installationId ?? null,policy?.managementAudience ?? null,policy?.authorityEpoch ?? null,policy ? context.sessionId ?? null : null]);
            });
            // A lost signing response still leaves a charged, recoverable intent.
            const capability = await storage.signUpload(stagingKey, expires);
            const providerExpiry = Date.parse(capability.expiresAt);
            if (!Number.isFinite(providerExpiry))
                throw new StorageError('Storage capability expiry is invalid');
            await database.execute('UPDATE storage_objects SET capability_expires_at=GREATEST(capability_expires_at,$2::timestamptz) WHERE id=$1', [id, new Date(providerExpiry + 60000).toISOString()]);
            return { id, capability, reservedBytes: String(2n * BigInt(ceiling)) };
        },
        async complete(context: ActorContext, id: string, claimedMime?: string) {
            const lease = crypto.randomUUID();
            let row = await database.transaction(async (tx) => {
                const [upload] = await tx.execute<UploadRecord>('SELECT ' + fields + ' FROM storage_objects WHERE id=$1', [id]);
                if (!upload || upload.actorUid !== context.actorUid)
                    throw new StorageError('Upload intent not found');
                if (upload.state === 'attached')
                    return upload;
                await checkUploadAuthority(tx, context, upload);
                await intentAuthority(tx, context, { module: upload.module, input: { dataType: upload.dataType, visibility: upload.visibility }, ...(upload.targetUid ? { targetUid: upload.targetUid, expectedRevision: upload.expectedRevision! } : {}) });
                const [claimed] = await tx.execute<UploadRecord>("UPDATE storage_objects SET state='checking',lease_token=$2,lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1 AND state IN ('pending','verified','checking') AND (lease_until IS NULL OR lease_until<clock_timestamp()) RETURNING " + fields, [id, lease]);
                if (!claimed)
                    throw new StorageError('Upload completion is already running or unavailable');
                return claimed;
            });
            if (row.state === 'attached')
                return posts.get(context, row.attachedPost!);
            try {
                const module = registry.get(row.module), maximum = Math.min(Number(row.ceiling), module.maximumBytes, limits.storage.maximumFileBytes ?? Number.MAX_SAFE_INTEGER);
                const bytes = await storage.read(row.stagingKey, maximum), verified = await inspectContent(bytes, row.dataType, maximum, claimedMime);
                const existing = await storage.inspect(row.finalKey);
                if (existing) {
                    const saved = await inspectContent(await storage.read(row.finalKey, maximum), row.dataType, maximum);
                    if (saved.sha256 !== verified.sha256)
                        throw new StorageError('Immutable publication conflict');
                }
                else {
                    try {
                        await storage.copy(row.stagingKey, row.finalKey, verified.mime);
                    }
                    catch (error) {
                        // A successful copy can lose its response; verify the immutable destination before continuing.
                        const found = await storage.inspect(row.finalKey);
                        if (!found)
                            throw error;
                    }
                    const copied = await inspectContent(await storage.read(row.finalKey, maximum), row.dataType, maximum);
                    if (copied.sha256 !== verified.sha256)
                        throw new StorageError('Immutable publication verification failed');
                }
                const verifiedRows = await database.execute("UPDATE storage_objects SET state='verified',actual_bytes=$2,mime_type=$3,sha256=$4,charged_bytes=ceiling+$2::bigint,error=NULL WHERE id=$1 AND state='checking' AND lease_token=$5 AND lease_until>clock_timestamp() RETURNING id", [id, String(verified.bytes), verified.mime, verified.sha256, lease]);
                if (!verifiedRows.length)
                    throw new StorageError('Upload completion lease expired; recovery inspection is required');
                const input: PostInput = { dataType: row.dataType, visibility: row.visibility, uploadId: id };
                return await (row.targetUid ? posts.update(context, row.targetUid, row.expectedRevision!, input) : posts.create(context, row.module, input));
            }
            catch (error) {
                await database.execute("UPDATE storage_objects SET lease_until=NULL,error='Completion failed; retry or clean the intent' WHERE id=$1 AND lease_token=$2 AND state IN ('checking','verified')", [id, lease]);
                throw error;
            }
        },
    };
}
export async function storageReport(database: SqlExecutor) {
    const [report] = await database.execute<{
        chargedBytes: string;
        unreconciled: string;
        pending: string;
        failed: string;
    }>("SELECT COALESCE(sum(charged_bytes),0)::text AS \"chargedBytes\",count(*) FILTER(WHERE state='unreconciled')::text AS unreconciled,count(*) FILTER(WHERE state IN ('pending','checking','verified','delete_pending'))::text AS pending,count(*) FILTER(WHERE error IS NOT NULL)::text AS failed FROM storage_objects WHERE state<>'deleted'");
    return report;
}
export async function markUnreferenced(tx: SqlExecutor, keys: string[] | null = null, batch = 500) {
    return tx.execute("UPDATE storage_objects s SET state='delete_pending' WHERE id IN (SELECT candidate.id FROM storage_objects candidate WHERE candidate.state='attached' AND ($1::text[] IS NULL OR candidate.final_key=ANY($1)) AND NOT EXISTS(SELECT 1 FROM posts p WHERE p.storage_key=candidate.final_key) AND NOT EXISTS(SELECT 1 FROM versions v WHERE v.storage_key=candidate.final_key) ORDER BY candidate.created_at,candidate.id LIMIT $2) RETURNING s.id", [keys, batch]);
}
export async function cleanupStorage({ database, storage, config, batch = 100 }: {
    database: Database;
    storage: StorageAdapter;
    config: DovetailConfig;
    batch?: number;
}) {
    if (!Number.isSafeInteger(batch) || batch < 1 || batch > 500)
        throw new InputValidationError('Storage cleanup batch must be 1-500');
    const age = resolveLimits(config.limits).storage.abandonedUploadHours, lease = crypto.randomUUID();
    const rows = await createLogger({ database, config }).transaction(async (tx) => {
        const orphaned = await markUnreferenced(tx, null, batch);
        const claimed = await tx.execute<{
            id: string;
            stagingKey: string | null;
            finalKey: string;
            state: string;
            stagePresent: number;
            finalPresent: number;
        }>(`UPDATE storage_objects SET state=CASE WHEN state='attached' THEN state ELSE 'delete_pending' END,lease_token=$3,lease_until=clock_timestamp()+interval '5 minutes' WHERE id IN (
      SELECT id FROM storage_objects WHERE (lease_until IS NULL OR lease_until<clock_timestamp()) AND capability_expires_at<clock_timestamp() AND
      (state='delete_pending' OR (state='attached' AND stage_present=1) OR (state IN ('pending','checking','verified') AND created_at<clock_timestamp()-$2::integer*interval '1 hour'))
      ORDER BY created_at,id LIMIT $1 FOR UPDATE SKIP LOCKED
    ) RETURNING id,staging_key AS "stagingKey",final_key AS "finalKey",state,stage_present AS "stagePresent",final_present AS "finalPresent"`, [batch, age, lease]);
        if (claimed.length || orphaned.length)
            await tx.audit({ kind: 'maintenance', action: 'storage_cleanup', outcome: 'success' });
        return claimed;
    });
    let deleted = 0;
    const failures: string[] = [];
    for (const row of rows) {
        try {
            // Refresh only this claim before network work; a large batch may outlast earlier leases.
            const claim = await database.execute("UPDATE storage_objects SET lease_until=clock_timestamp()+interval '5 minutes' WHERE id=$1 AND lease_token=$2 RETURNING id", [row.id, lease]);
            if (!claim.length) {
                failures.push(row.id);
                continue;
            }
            if (row.stagingKey && row.stagePresent)
                await storage.delete(row.stagingKey);
            if (row.state !== 'attached' && row.finalPresent)
                await storage.delete(row.finalKey);
            if (row.state === 'attached')
                await database.execute("UPDATE storage_objects SET stage_present=0,charged_bytes=actual_bytes,lease_until=NULL,error=NULL WHERE id=$1 AND lease_token=$2", [row.id, lease]);
            else
                await database.execute("UPDATE storage_objects SET stage_present=0,final_present=0,charged_bytes=0,state='deleted',lease_until=NULL,error=NULL WHERE id=$1 AND lease_token=$2", [row.id, lease]);
            deleted++;
        }
        catch {
            await database.execute("UPDATE storage_objects SET lease_until=NULL,error='Physical deletion failed; charged space retained' WHERE id=$1 AND lease_token=$2", [row.id, lease]);
            failures.push(row.id);
        }
    }
    return { processed: rows.length, deleted, failures };
}
export type UploadService = ReturnType<typeof createUploadService>;
export type StorageReport = Awaited<ReturnType<typeof storageReport>>;
export type StorageCleanupResult = Awaited<ReturnType<typeof cleanupStorage>>;
