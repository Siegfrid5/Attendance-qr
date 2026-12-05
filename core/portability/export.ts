// Implementation scope, wiring and restore checks: docs/EXTENSIONS.md#portable-bundles.
// Deferred portability entry point; no export implementation is shipped in Phase 1.
import { NotImplementedError } from '../errors/index.ts';
export default function exportBundle() { throw new NotImplementedError('Dovetail export is not implemented (deferred).'); }
