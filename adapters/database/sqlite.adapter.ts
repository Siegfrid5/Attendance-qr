// SQLite is not implemented; Phase 1 uses embedded Postgres for offline tests.
// Contract, wiring and security checklist: docs/EXTENSIONS.md#database-and-storage.
import { NotImplementedError } from '../../core/errors/index.ts';
export function createSqliteAdapter(): never { throw new NotImplementedError('Dovetail SQLite adapter is not implemented.'); }
