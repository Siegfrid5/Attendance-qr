// Postgres.js runs on Bun and Node. Core receives only this transaction/counter contract.
import type { DatabaseAdapterOptions, DatabaseAdapter, DatabaseTransaction, SqlTransaction } from '../../core/lib/db.ts';
import type { CounterName } from '../../core/uid/counter.ts';
import postgres from 'postgres';
import { createPostgresDb, postgresTransaction } from '../../core/lib/db.ts';
import { DatabaseError, ConfigurationError, DovetailError } from '../../core/errors/index.ts';
export function createPostgresAdapter({ url, schema = 'public', max = 1 }: DatabaseAdapterOptions): DatabaseAdapter {
  if (!url) throw new ConfigurationError('Database connection URL is required');
  if (!/^[a-z][a-z0-9_]*$/.test(schema)) throw new ConfigurationError('Invalid database schema name');
  const client = postgres(url, { prepare: false, max, connect_timeout: 10, idle_timeout: 20 });
  const database = createPostgresDb(client);
  async function counter(tx: SqlTransaction, name: CounterName) {
    if (!['account', 'guest', 'post'].includes(name)) throw new ConfigurationError('Unknown counter');
    const rows = await tx.execute<{ value: string }>('UPDATE uid_counter SET value = value + 1 WHERE name = $1 RETURNING value::text AS value', [name]);
    if (rows.length !== 1) throw new DatabaseError('Counter is missing; apply migrations first');
    return BigInt(rows[0].value);
  }
  async function transaction<T>(callback: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    try {
      return await postgresTransaction(database, async tx => {
        await tx.execute(`SET LOCAL search_path TO "${schema}", pg_catalog`);
        return callback({ ...tx, nextCounter: name => counter(tx, name) });
      });
    } catch (cause) {
      if (cause instanceof DovetailError) throw cause;
      throw new DatabaseError('Database operation failed', { cause });
    }
  }
  return {
    transaction,
    execute: (query, parameters) => transaction(tx => tx.execute(query, parameters)),
    nextCounter: name => transaction(tx => tx.nextCounter(name)),
    close: () => client.end({ timeout: 5 }),
  };
}
