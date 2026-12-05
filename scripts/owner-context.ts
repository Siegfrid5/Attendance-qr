// Owner commands inspect the current schema and immutable ledger; this helper never migrates.
import type { SqlExecutor } from '../core/lib/db.ts';
import { readMigrationFiles } from '../core/lib/db.ts';
import { migrationsFolder, dovetailObjects } from './migrate.ts';
import { ConfigurationError } from '../core/errors/index.ts';
export async function assertOwnerReady(tx: SqlExecutor) {
    const [{ schema, owner }] = await tx.execute<{
        schema: string;
        owner: number;
    }>('SELECT current_schema() AS schema,current_user::regrole::oid AS owner');
    if (!schema || schema === 'pg_catalog' || schema === 'information_schema')
        throw new ConfigurationError('Explicit application schema is required');
    const objects = await tx.execute<{
        relname: string;
        relowner: number;
    }>('SELECT relname,relowner FROM pg_class WHERE relnamespace=$1::regnamespace AND relname=ANY($2::text[])', [schema, dovetailObjects.tables]);
    if (objects.length !== dovetailObjects.tables.length || objects.some(o => o.relowner !== owner))
        throw new ConfigurationError('Current schema requires the Dovetail object owner; runtime credentials cannot perform owner operations');
    const expected = readMigrationFiles({ migrationsFolder }), existing = await tx.execute<{
        hash: string;
        created_at: string;
    }>('SELECT hash,created_at::text AS created_at FROM _dovetail_migrations ORDER BY created_at');
    if (existing.length !== expected.length || expected.some((m, i) => m.hash !== existing[i].hash || String(m.folderMillis) !== existing[i].created_at))
        throw new ConfigurationError('Apply current migrations before owner operations');
    return schema;
}
