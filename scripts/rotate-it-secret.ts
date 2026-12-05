// Explicit host-only rotate-it-secret entry; importing it performs no operation.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recoveryFromEnvironment } from './it-recovery.ts';
import { ConfigurationError, InputValidationError } from '../core/errors/index.ts';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(JSON.stringify(await recoveryFromEnvironment('rotate')));
    }
    catch (error) {
        console.error(error instanceof ConfigurationError || error instanceof InputValidationError ? error.message : 'IT owner operation failed; private values withheld.');
        process.exitCode = 1;
    }
}
