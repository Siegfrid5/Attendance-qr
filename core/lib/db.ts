// The only Drizzle import boundary, including schemas and migration readers.
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import type { CounterStore, CounterName } from '../uid/counter.ts';
export { pgTable, pgSequence, text, bigint, integer, boolean, date, timestamp, jsonb, uniqueIndex, index, check, foreignKey } from 'drizzle-orm/pg-core';
export { sql } from 'drizzle-orm';
export { drizzle as createPostgresDb } from 'drizzle-orm/postgres-js';
export { readMigrationFiles } from 'drizzle-orm/migrator';

// Keep Drizzle's pinned session API here; raw SQL and ORM queries share one transaction.
export function postgresTransaction<T>(database: PostgresJsDatabase, callback: (tx: SqlTransaction) => Promise<T>): Promise<T> {
  return database.transaction(db => callback({
    db,
    execute: (query, parameters = []) => (db as unknown as { _: { session: { queryObjects<Row extends object>(query: string, parameters: unknown[]): Promise<Row[]> } } })._.session.queryObjects(query, parameters),
  }), { isolationLevel: 'read committed' });
}

// Test-only driver: lazy import keeps the dev-only PGlite dependency off production paths.
export async function createEmbeddedDb(client: PGlite | PGliteTransaction) {
  const { drizzle } = await import('drizzle-orm/pglite');
  // The test transaction exposes query(); Drizzle declares only the complete PGlite client.
  return drizzle(client as PGlite);
}

export type PGlite = Extract<Parameters<typeof import('drizzle-orm/pglite').drizzle>[0], { query: unknown }>;
export type PGliteTransaction = Pick<PGlite, 'query'>;
export type DatabaseOrm = PostgresJsDatabase | PgliteDatabase;
export interface SqlExecutor {
  execute<Row extends object = Record<string, unknown>>(query: string, parameters?: unknown[]): Promise<Row[]>;
}
export interface SqlTransaction extends SqlExecutor { db: DatabaseOrm; }
export interface DatabaseTransaction extends SqlTransaction, CounterStore {
  nextCounter(name: CounterName): Promise<bigint>;
}
export interface Database extends SqlExecutor, CounterStore {
  transaction<T>(callback: (tx: DatabaseTransaction) => Promise<T>): Promise<T>;
}
export interface DatabaseAdapter extends Database { close(): Promise<void>; }
export interface DatabaseAdapterOptions { url: string; schema?: string; max?: number; }
