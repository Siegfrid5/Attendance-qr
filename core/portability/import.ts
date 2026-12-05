// Implementation scope, wiring and restore checks: docs/EXTENSIONS.md#portable-bundles.
// Deferred portability entry point; importing data is not implemented.
import { NotImplementedError } from '../errors/index.ts';
export default function importBundle() { throw new NotImplementedError('Dovetail import is not implemented (deferred).'); }
