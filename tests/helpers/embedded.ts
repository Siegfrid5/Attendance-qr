// Test-only embedded Postgres driver. Production never imports PGlite.
import { PGlite } from '@electric-sql/pglite';
import { createEmbeddedDb } from '../../core/lib/db.ts';

export async function createEmbeddedAdapter({schema='public'}: {schema?: string}={}): Promise<import('../../core/lib/db.ts').DatabaseAdapter> {
  if (!/^[a-z][a-z0-9_]*$/.test(schema)) throw new Error('Invalid test schema');
  const client = new PGlite();
  if(schema!=='public') await client.exec(`CREATE SCHEMA "${schema}"`);

  const transaction = <T>(callback: (tx: import('../../core/lib/db.ts').DatabaseTransaction) => Promise<T>): Promise<T> => client.transaction(async connection => {
    await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await connection.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);

    const tx: import('../../core/lib/db.ts').DatabaseTransaction = {
      execute: async <Row extends object>(query: string,parameters: unknown[]=[]) => (await connection.query<Row>(query,parameters)).rows,
      db: await createEmbeddedDb(connection),
      async nextCounter(name) {
        if (!['account', 'guest', 'post'].includes(name)) throw new Error('Unknown counter');
        const rows = await  (tx.execute('UPDATE uid_counter SET value = value + 1 WHERE name = $1 RETURNING value::text AS value', [name]) as Promise<Array<{"value": string}>>);
        if (rows.length !== 1) throw new Error('Missing counter');
        return BigInt(rows[0].value);
      },
    };
    return callback(tx);
  });
  return {
    execute: (query,parameters=[]) => transaction(tx=>tx.execute(query,parameters)),
    transaction,
    nextCounter: name => transaction(tx=>tx.nextCounter(name)),
    close: () => client.close(),
  };
}
