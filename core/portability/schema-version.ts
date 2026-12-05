// Implementation scope, wiring and restore checks: docs/EXTENSIONS.md#portable-bundles.
// Deferred portable bundle versioning; Drizzle migration history is separate.
import { NotImplementedError } from '../errors/index.ts';
export default function schemaVersion() { throw new NotImplementedError('Dovetail portable schema versioning is not implemented (deferred).'); }
