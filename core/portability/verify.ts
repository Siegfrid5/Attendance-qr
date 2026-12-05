// Implementation scope, wiring and restore checks: docs/EXTENSIONS.md#portable-bundles.
// Deferred portability entry point; migration verification is not implemented.
import { NotImplementedError } from '../errors/index.ts';
export default function verifyBundle() { throw new NotImplementedError('Dovetail verify is not implemented (deferred).'); }
