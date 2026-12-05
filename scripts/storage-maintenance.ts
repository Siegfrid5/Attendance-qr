// Host-invoked storage maintenance; never imported by public request handlers.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import defaults from '../dovetail.config.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { createLocalStorage } from '../adapters/storage/local.adapter.ts';
import { createSupabaseStorage } from '../adapters/storage/supabase.adapter.ts';
import type { StorageAdapter } from '../adapters/storage/storage.interface.ts';
import { cleanupStorage, storageReport } from '../core/storage/uploads.ts';
import { resolveLimits } from '../core/lib/validate.ts';
import type { Database } from '../core/lib/db.ts';
import { ConfigurationError, InputValidationError } from '../core/errors/index.ts';
// Explicit owner attestation after physical inspection; unknown sizes never become zero by default.
export async function reconcileStorageObject(database: Database, { id, bytes, mime, sha256 }: {
    id: string;
    bytes: number;
    mime: string;
    sha256: string;
}) {
    if (!Number.isSafeInteger(bytes) || bytes < 1 || !mime || !/^[a-f0-9]{64}$/.test(sha256))
        throw new InputValidationError('Reviewed file metadata is required');
    return database.transaction(async (tx) => {
        const rows = await tx.execute("UPDATE storage_objects SET state='attached',charged_bytes=$2,actual_bytes=$2,mime_type=$3,sha256=$4 WHERE id=$1 AND state='unreconciled' RETURNING id", [id, bytes, mime, sha256]);
        if (!rows.length)
            throw new InputValidationError('Unreconciled storage object not found');
        await tx.execute("INSERT INTO logs(action,target_uid,outcome,event_class,event_kind) VALUES ('storage_reconciled',$1,'success','mandatory','maintenance')", [id]);
        return { reconciled: id };
    });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    let database: ReturnType<typeof createPostgresAdapter> | undefined;
    try {
        const [command, ...args] = process.argv.slice(2);
        if (!['report', 'cleanup', 'reconcile'].includes(command))
            throw new ConfigurationError('Usage: bun run storage:maintenance report|cleanup [--apply]|reconcile ID BYTES MIME SHA256 --apply');
        if (!process.env.DATABASE_URL_DIRECT)
            throw new ConfigurationError('DATABASE_URL_DIRECT is required for host storage maintenance');
        database = createPostgresAdapter({ url: process.env.DATABASE_URL_DIRECT, schema: process.env.DOVETAIL_DATABASE_SCHEMA ?? 'public' });
        if (command === 'report' || command === 'cleanup' && !args.includes('--apply'))
            console.log(JSON.stringify(await storageReport(database)));
        else if (command === 'reconcile') {
            if (args.length !== 5 || args[4] !== '--apply')
                throw new ConfigurationError('Reconcile requires inspected metadata and --apply');
            console.log(JSON.stringify(await reconcileStorageObject(database, { id: args[0], bytes: Number(args[1]), mime: args[2], sha256: args[3] })));
        }
        else {
            const adapter = process.env.DOVETAIL_STORAGE_ADAPTER || defaults.adapters.storage;
            let storage: StorageAdapter;
            switch (adapter) {
                case 'supabase':
                    storage = createSupabaseStorage({ url: process.env.SUPABASE_URL ?? '', secretKey: process.env.SUPABASE_STORAGE_SECRET_KEY ?? '', bucket: process.env.SUPABASE_STORAGE_BUCKET ?? '' });
                    break;
                case 'local':
                    storage = createLocalStorage({ root: process.env.DOVETAIL_STORAGE_ROOT ?? '', secret: process.env.SESSION_SECRET ?? '', maximumBytes: resolveLimits(defaults.limits).storage.maximumFileBytes ?? 10485760 });
                    break;
                default:
                    throw new ConfigurationError('Storage adapter is not implemented');
            }
            const result = await cleanupStorage({ database, storage, config: defaults });
            console.log(JSON.stringify(result));
        }
    }
    catch (error) {
        console.error(error instanceof ConfigurationError ? error.message : 'Storage maintenance failed; credentials withheld.');
        process.exitCode = 1;
    }
    finally {
        await database?.close();
    }
}
