// Disposable local-only browser host. No owner capability is reachable through HTTP.
import { withPostgresSchema } from '../tests/helpers/postgres.ts';
import { withRuntimeDatabase } from '../tests/helpers/runtime.ts';
import { phase5Fixture } from '../tests/helpers/phase5.ts';
import { discoverModules } from '../core/lib/modules.ts';
import { recoverIt } from '../scripts/it-recovery.ts';
import { createApp } from '../server/app.ts';
import type { Application } from '../server/app.ts';
import { createLocalStorage } from '../adapters/storage/local.adapter.ts';
import { startBunServer } from '../adapters/hosting/bun-server/adapter.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withRemoteBrowserServer } from './remote-server.ts';
import { feedingFixture } from '../tests/helpers/feeding.ts';
const url = process.env.TEST_DATABASE_URL;
const profile = process.env.DOVETAIL_BROWSER_PROFILE ?? 'local';
if (!['local', 'direct', 'cloudflare', 'feeding'].includes(profile)) throw Error('Unknown browser fixture profile');
if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
    throw Error('Browser fixtures require a dedicated local TEST_DATABASE_URL');
try {
    await withPostgresSchema(url, 'dovetail_browser_', async (owner, schema) => {
        if (profile === 'feeding') {
            const username = process.env.FEEDING_TEST_ADMIN_USERNAME, password = process.env.FEEDING_TEST_ADMIN_PASSWORD;
            if (!username || !password) throw Error('Feeding browser fixture credentials are required');
            const setup = await feedingFixture(owner, { username, password });
            await withRuntimeDatabase(owner, async database => {
                let app!: Application;
                const host = startBunServer({
                    app: { fetch: (...args) => app.fetch(...args) }, registry: setup.registry, feeding: true, port: 0,
                    clientRoot: fileURLToPath(new URL('../dist/client/', import.meta.url)),
                });
                try {
                    const origin = 'http://localhost:' + host.port;
                    app = createApp({ ...setup, database, origin });
                    console.log(JSON.stringify({ ready: true, origin, schema }));
                    await new Promise<void>(done => {
                        process.once('SIGTERM', done); process.once('SIGINT', done);
                        process.stdin.once('end', done); process.stdin.resume();
                    });
                } finally { host.stop(true); }
            }, true);
            return;
        }
        const setup = await phase5Fixture(owner);
        setup.registry = await discoverModules(fileURLToPath(new URL('../modules/', import.meta.url)));
        await setup.registry.synchronize(owner);
        setup.config.limits.overrides.sessions = { liveGuestCap: 1 };
        const root = await mkdtemp(join(tmpdir(), 'dovetail-browser-files-'));
        const rel = relative(resolve(tmpdir()), root);
        if (rel.startsWith('..') || isAbsolute(rel))
            throw Error('Unsafe fixture storage root');
        try {
            if (profile === 'direct' || profile === 'cloudflare') {
                await withRemoteBrowserServer(owner, schema, setup, root, profile, async function remoteReady(address): Promise<void> {
                    try {
                        console.log(JSON.stringify({ ready: true, ...address, schema }));
                        await new Promise<void>(function lifetime(done): void {
                            process.once('SIGTERM', done); process.once('SIGINT', done); process.stdin.once('end', done); process.stdin.resume();
                        });
                    } catch (error) { throw error; }
                });
                return;
            }
            await withRuntimeDatabase(owner, async (database) => {
                let app!: Application;
                const proxy: Pick<Application, 'fetch'> = { fetch: (...args) => app.fetch(...args) };
                const host = startBunServer({ app: proxy, registry: setup.registry, itPath: setup.it.loginPath, port: 0, clientRoot: fileURLToPath(new URL('../dist/client/', import.meta.url)) });
                const origin = 'http://localhost:' + host.port;
                const storage = createLocalStorage({ root, secret: setup.sessionSecret, origin, maximumBytes: 1024 });
                app = createApp({ database, ...setup, origin, storage });
                const [{ role }] = await owner.execute<{
                    role: string;
                }>('SELECT current_user AS role');
                console.log(JSON.stringify({ ready: true, origin, schema, role }));
                try {
                    await new Promise<void>(done => {
                        // Fixture-only owner control uses a private process pipe, never an HTTP route.
                        let buffer='',pending=Promise.resolve();
                        process.stdin.setEncoding('utf8');process.stdin.on('data',(chunk:string)=>{buffer+=chunk;let at:number;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);pending=pending.then(async()=>{const input=JSON.parse(line);if(input.operation!=='transfer')throw Error('Unknown fixture operation');const request={operation:'transfer' as const,uid:'001-2026-09-0001',expectedGeneration:'1',username:input.username,password:input.password,currentCredentials:setup.it,replacementCredentials:input.it};const preview=await recoverIt(owner,setup.config,request);await recoverIt(owner,setup.config,{...request,apply:true,confirmation:preview.confirmation});app=createApp({database,...setup,it:input.it,origin,storage});console.log(JSON.stringify({handover:true}));}).catch(()=>{console.log(JSON.stringify({handover:false}));});}});
                        process.once('SIGTERM',done);process.once('SIGINT',done);process.stdin.once('end',()=>{void pending.then(done);});process.stdin.resume();
                    });
                }
                finally {
                    await host.stop(true);
                }
            });
        }
        finally {
            await rm(root, { recursive: true, force: true });
        }
    });
}
catch (error) {
    console.error('Browser fixture failed: ' + (error instanceof Error ? error.name : 'unknown'));
    process.exitCode = 1;
}
