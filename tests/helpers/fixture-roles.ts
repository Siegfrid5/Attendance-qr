// Test-only role ownership and cleanup; never alter or register an existing role.
import type { Database } from '../../core/lib/db.ts';
import {createControlledRole,quoteIdentifier} from '../../scripts/database-admin.ts';
import type {ReceiptJournal} from '../../scripts/database-admin.ts';
export {quoteIdentifier};
interface CreatedRole { name: string; oid: number; }
export class FixtureRoles {
  private readonly created = new Map<string, CreatedRole>();
  readonly administrator: Database;
  readonly journal?: ReceiptJournal;
  constructor(administrator: Database, journal?: ReceiptJournal) { this.administrator = administrator; this.journal = journal; }
  async create(creator: Database, name: string, options = 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS'): Promise<CreatedRole> {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Invalid fixture role identifier');
    const [{creatorRole}] = await creator.execute<{creatorRole: string}>('SELECT current_user AS "creatorRole"');
    const role = await createControlledRole(this.administrator, name, options, creatorRole, role => this.journal?.role(role));
    this.created.set(name, role);
    return role;
  }
  async drop(name: string): Promise<void> {
    const expected = this.created.get(name);
    if (!expected) throw new Error('Refusing to drop an unregistered fixture role: ' + name);
    const actual = await this.administrator.execute<{oid: number}>('SELECT oid FROM pg_roles WHERE rolname=$1', [name]);
    if (actual.length && actual[0].oid !== expected.oid) throw new Error('Fixture role identity changed: ' + name);
    if (actual.length) await this.administrator.execute('DROP ROLE ' + quoteIdentifier(name));
    this.created.delete(name);
  }
  pending(): string[] { return [...this.created.keys()].reverse(); }
}
const registries = new WeakMap<Database, FixtureRoles>();
export function registerFixtureRoles(database: Database, roles: FixtureRoles): void { registries.set(database, roles); }
export function fixtureRoles(database: Database): FixtureRoles {
  let roles = registries.get(database);
  if (!roles) { roles = new FixtureRoles(database); registries.set(database, roles); }
  return roles;
}
export async function runWithCleanup<T>(operation: () => Promise<T>, cleanup: () => readonly (() => Promise<unknown>)[]): Promise<T> {
  let result!: T, primary: unknown, failed = false;
  try { result = await operation(); } catch (error) { primary = error; failed = true; }
  const errors: unknown[] = [];
  for (const action of cleanup()) { try { await action(); } catch (error) { errors.push(error); } }
  if (failed && errors.length) throw new AggregateError([primary, ...errors], 'Fixture operation failed and cleanup failed', {cause: primary});
  if (failed) throw primary;
  if (errors.length) throw new AggregateError(errors, 'Fixture cleanup failed');
  return result;
}
