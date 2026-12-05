// Upgrade a genuine Phase 1 schema; conflicting case variants must roll back safely.
import { expect } from 'bun:test';
import { readMigrationFiles } from '../../core/lib/db.ts';
import { applyMigrations,migrationsFolder } from '../../scripts/migrate.ts';
import { rejected } from './accounts.contract.ts';

export async function runUsernameMigrationContract(db: import('../../core/lib/db.ts').Database) {
  const migrations=readMigrationFiles({migrationsFolder});
  await db.transaction(async tx=>{
    await tx.execute('CREATE TABLE _dovetail_migrations(hash text PRIMARY KEY,created_at bigint NOT NULL UNIQUE)');
    for(const migration of migrations.slice(0,2)) {
      for(const statement of migration.sql)if(statement.trim())await tx.execute(statement);
      await tx.execute('INSERT INTO _dovetail_migrations(hash,created_at) VALUES ($1,$2)',[migration.hash,String(migration.folderMillis)]);
    }
    await tx.execute("INSERT INTO accounts(uid,username,password_hash,role) VALUES ('it','Sample','$argon2id$fixture','IT')");
    await tx.execute("INSERT INTO accounts(uid,username,password_hash,role,status,created_by) VALUES ('member','sample','$argon2id$fixture','member','deleted','it')");
  });
  const failure=await rejected(applyMigrations(db));
  const messages=[]; for(let error=failure;error;error= (error.cause as typeof failure))messages.push(error.message);
  expect(messages.join(' ')).toContain('Case-insensitive username collision');
  expect((await  (db.execute('SELECT count(*)::integer AS count FROM _dovetail_migrations') as Promise<Array<{"count": number}>>))[0].count).toBe(2);
  expect((await  (db.execute("SELECT conname FROM pg_constraint WHERE conrelid='accounts'::regclass AND conname='accounts_username_unique'") as Promise<Array<{"conname": string}>>)).length).toBe(1);
  expect((await  (db.execute("SELECT indexname FROM pg_indexes WHERE schemaname=current_schema() AND indexname='accounts_username_lower_unique'") as Promise<Array<{"indexname": string}>>)).length).toBe(0);
  expect((await  (db.execute('SELECT username FROM accounts ORDER BY uid') as Promise<Array<{"username": string}>>)).map(row=>row.username)).toEqual(['Sample','sample']);
  await db.execute("UPDATE accounts SET username='distinct' WHERE uid='member'");
  await applyMigrations(db);
  await applyMigrations(db);
  expect((await  (db.execute('SELECT count(*)::integer AS count FROM _dovetail_migrations') as Promise<Array<{"count": number}>>))[0].count).toBe(migrations.length);
  await rejected(db.execute("INSERT INTO accounts(uid,username,password_hash,role,created_by) VALUES ('duplicate','SAMPLE','$argon2id$fixture','member','it')"));
  await db.execute("UPDATE accounts SET status='deleted' WHERE uid='member'");
  await rejected(db.execute("INSERT INTO accounts(uid,username,password_hash,role,created_by) VALUES ('deleted-copy','DISTINCT','$argon2id$fixture','member','it')"));
}
