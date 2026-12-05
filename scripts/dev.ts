// Native development process supervisor; no source mounts or Docker requirement.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const env = { ...process.env, NODE_ENV: 'development' }, children = [spawn(process.execPath, ['--watch', 'server/start.ts'], { env, stdio: 'inherit' }), spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--config', 'client/vite.config.ts'], { env, stdio: 'inherit' })];
    const stop = () => {
        for (const child of children)
            child.kill();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    for (const child of children)
        child.once('exit', code => {
            if (code)
                process.exitCode = code;
            stop();
        });
}
