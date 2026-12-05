// Implementation scope, wiring and restore checks: docs/EXTENSIONS.md#portable-bundles.
// Deferred portable bundle manifest contract; review before implementation.
import { NotImplementedError } from '../errors/index.ts';
export default function createManifest() { throw new NotImplementedError('Dovetail bundle manifest is not implemented (deferred).'); }
