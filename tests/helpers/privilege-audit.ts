// Test-only additive recipients: actual provider roles are always included.
import type { Database, DatabaseTransaction, SqlExecutor } from '../../core/lib/db.ts';
import { catalogPrivilegesSql, defaultPrivilegesSql } from '../../scripts/database-privileges.ts';
const marker = "WHERE rolname IN ('anon','authenticated','service_role')";
export function withAdditionalAuditRecipients(database: Database, roles: readonly string[]): Database {
  if (!roles.length || roles.some(role => !/^dovetail_[a-z0-9_]+$/.test(role))) throw new Error('Invalid additional fixture recipients');
  function executor(original: SqlExecutor): SqlExecutor {
    return {execute<Row extends object>(query: string, args?: unknown[]): Promise<Row[]> {
      if (query !== catalogPrivilegesSql && query !== defaultPrivilegesSql) return original.execute<Row>(query, args);
      if (!query.includes(marker)) throw new Error('Known privilege query recipient marker changed');
      const expected = query === catalogPrivilegesSql ? 1 : 0;
      if ((args?.length ?? 0) !== expected) throw new Error('Known privilege query parameter shape changed');
      return original.execute<Row>(query.replace(marker, marker + ' OR rolname = ANY($' + (expected + 1) + '::text[])'), [...(args ?? []), [...roles]]);
    }};
  }
  return {...database, ...executor(database), transaction: callback => database.transaction(tx => {
    const wrapped: DatabaseTransaction = {...tx, ...executor(tx)};
    return callback(wrapped);
  })};
}
