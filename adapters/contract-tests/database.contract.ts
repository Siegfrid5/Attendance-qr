// Shared adapter assertions: every test database runs the application migrations.
import { expect } from 'bun:test';
import { applyMigrations, feedingMutableTables, feedingInsertOnlyTables } from '../../scripts/migrate.ts';
import { createUidGenerator } from '../../core/uid/generator.ts';
import uidConfig from '../../config/uid.config.ts';
import { modules } from '../../db/schema/index.ts';
// Await network I/O before asserting: Bun 1.3.14 on Windows stalled in .rejects.toThrow().

async function expectRejected(promise: Promise<unknown>) {
  const error = await promise.then(() => undefined, cause => cause);
  expect(error).toBeInstanceOf(Error);
}

export async function runDatabaseContract(db: import('../../core/lib/db.ts').Database) {
  await applyMigrations(db);
  await applyMigrations(db); // Checked-in history is idempotent.
  // ORM and parameterized SQL must share schema scope, visibility and rollback.
  let visibleId, rollbackError;
  try {
    await db.transaction(async tx => {
      await tx.db.insert(modules).values({ id: 'rollback', name: 'Rollback', route: '/rollback' });
      visibleId = (await  (tx.execute('SELECT id FROM modules WHERE id=$1', ['rollback']) as Promise<Array<{"id": string}>>))[0].id;
      throw new Error('rollback probe');
    });
  } catch (error) { rollbackError = error; }
  expect(rollbackError).toBeInstanceOf(Error);
  expect( (visibleId as unknown)).toBe('rollback');
  expect(await  (db.execute('SELECT id FROM modules') as Promise<Array<{"id": string}>>)).toEqual([]);
  await db.transaction(async tx => {
    await tx.db.insert(modules).values({ id: 'commit', name: 'Commit', route: '/commit' });
    expect((await tx.db.select().from(modules))[0].id).toBe('commit');
  });
  expect((await  (db.execute('SELECT id FROM modules') as Promise<Array<{"id": string}>>))[0].id).toBe('commit');
  const uid = createUidGenerator({ counter: db, config: uidConfig, now: () => new Date('2026-09-01T00:00:00Z'), random: () => 4821 });
  const it = await uid.account('IT');
  await db.execute('INSERT INTO accounts(uid, username, password_hash, role) VALUES ($1,$2,$3,$4)', [it, 'it', '$argon2id$test-fixture', 'IT']);
  await expectRejected(db.execute('INSERT INTO accounts(uid,username,password_hash,role) VALUES ($1,$2,$3,$4)', ['duplicate', 'duplicate', '$argon2id$fixture', 'IT']));
  for (const query of [
    "DELETE FROM accounts WHERE role='IT'",
    "UPDATE accounts SET role='admin' WHERE role='IT'",
    "UPDATE accounts SET status='suspended' WHERE role='IT'",
    "UPDATE accounts SET status='deleted' WHERE role='IT'",
    "UPDATE accounts SET uid='changed' WHERE role='IT'",
    'TRUNCATE accounts CASCADE',
  ]) await expectRejected(db.execute(query));
  // Password/username changes remain possible for later recovery and transfer.
  await db.execute("UPDATE accounts SET username='new-it' WHERE role='IT'");
  const member = await uid.account('member');
  await db.execute('INSERT INTO accounts(uid, username, password_hash, role, created_by) VALUES ($1,$2,$3,$4,$5)', [member, 'member', '$argon2id$fixture', 'member', it]);
  await db.execute("UPDATE accounts SET status='deleted' WHERE uid=$1", [member]);
  expect(await db.nextCounter('account')).toBe(3n);
  await db.execute('DELETE FROM accounts WHERE uid=$1', [member]);
  expect(await db.nextCounter('account')).toBe(4n);
  expect(await db.nextCounter('guest')).toBe(1n);
  expect(await db.nextCounter('post')).toBe(1n);
  await db.execute('INSERT INTO modules(id,name,route) VALUES ($1,$2,$3)', ['example', 'Example', '/example']);
  await db.execute('INSERT INTO posts(uid,creator_uid,module,data_type,data) VALUES ($1,$2,$3,$4,$5::jsonb)', [it+'::000001', it, 'example', 'string', '"hello"']);
  await db.execute('INSERT INTO logs(actor_uid,action,target_uid,outcome,session_id) VALUES ($1,$2,$3,$4,$5)', [it, 'created', it+'::000001', 'success', 'expired-session']);
  for (const query of ["UPDATE logs SET action='changed'", 'DELETE FROM logs', 'TRUNCATE logs']) await expectRejected(db.execute(query));
  await db.execute('DELETE FROM posts WHERE uid=$1', [it+'::000001']);
  expect(await db.nextCounter('post')).toBe(2n);
  expect((await  (db.execute('SELECT actor_uid, target_uid, session_id FROM logs') as Promise<Array<{"actor_uid": string; "target_uid": string; "session_id": string}>>))[0]).toEqual({ actor_uid: it, target_uid: it+'::000001', session_id: 'expired-session' });
  for (const query of ["UPDATE uid_counter SET value=0 WHERE name='account'", "DELETE FROM uid_counter WHERE name='account'", 'TRUNCATE uid_counter']) await expectRejected(db.execute(query));
  await db.execute("UPDATE uid_counter SET value=9007199254740992 WHERE name='account'");
  expect(await db.nextCounter('account')).toBe(9007199254740993n);
  const tables = await  (db.execute("SELECT relname FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relrowsecurity ORDER BY relname") as Promise<Array<{"relname": string}>>);
  expect(tables.map(table=>table.relname)).toEqual(['accounts','logs','modules','overwatch_policy','posts','rate_windows','sessions','storage_objects','uid_counter','versions',...feedingMutableTables,...feedingInsertOnlyTables].sort());
}
