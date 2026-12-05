// Fresh browser, schema, controlled roles and private disk root for every case.
import { spawn } from 'node:child_process';
import { test as base, expect } from './lib/playwright.ts';
import type { Page } from './lib/playwright.ts';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import type { DatabaseAdapter } from '../core/lib/db.ts';
import { password, itCredentials } from '../tests/helpers/phase5.ts';
import { TOTP, Secret } from '../core/lib/totp.ts';
import { createFeedingAdminFixture } from '../tests/helpers/feeding.ts';
import type { FeedingAdminFixture } from '../tests/helpers/feeding.ts';
interface Site {
    origin: string;
    bypassOrigin?: string;
    feedingAdmin?: FeedingAdminFixture;
    database: DatabaseAdapter;
    transfer(input:{username:string;password:string;it:typeof itCredentials & {generation:string}}):Promise<void>;
}
export const test = base.extend<{
    site: Site;
    overwatchProfile: 'local' | 'direct' | 'cloudflare' | 'feeding';
}>({ overwatchProfile: ['local', { option: true }], site: async ({ overwatchProfile }, use, info) => {
        const url = process.env.TEST_DATABASE_URL;
        if (!url || !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
            throw Error('test:e2e requires dedicated local TEST_DATABASE_URL');
        const env = { ...process.env };
        for (const key of Object.keys(env))
            if (/DATABASE|PASSWORD|TOKEN|SECRET|SUPABASE|^IT_/i.test(key))
                delete env[key];
        env.TEST_DATABASE_URL = url;
        env.DOVETAIL_BROWSER_PROFILE = overwatchProfile;
        const feedingAdmin = overwatchProfile === 'feeding' ? createFeedingAdminFixture() : undefined;
        if (feedingAdmin) {
            env.FEEDING_TEST_ADMIN_USERNAME = feedingAdmin.username;
            env.FEEDING_TEST_ADMIN_PASSWORD = feedingAdmin.password;
        }
        const child = spawn('bun', ['--no-env-file', 'e2e/server.ts'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '';
        const stderr: string[] = [];
        child.stderr.on('data', chunk => stderr.push(String(chunk)));
        let timer: ReturnType<typeof setTimeout> | undefined, database: DatabaseAdapter | undefined;
        try {
            const ready = await new Promise<{
                origin: string;
                schema: string;
                bypassOrigin?: string;
            }>((done, reject) => {
                timer = setTimeout(() => reject(Error('Browser fixture readiness barrier expired')), info.timeout * 0.8);
                child.on('error', () => reject(Error('Could not start Bun browser fixture')));
                child.on('exit', () => reject(Error('Browser fixture exited before readiness')));
                child.stdout.on('data', chunk => {
                    output += String(chunk);
                    for (const line of output.split('\n')) {
                        try {
                            const value = JSON.parse(line);
                            if (value.ready) {
                                clearTimeout(timer);
                                done(value);
                                return;
                            }
                        }
                        catch { }
                    }
                });
            });
            database = createPostgresAdapter({ url, schema: ready.schema });
            await use({ origin: ready.origin, bypassOrigin: ready.bypassOrigin, feedingAdmin, database,transfer:async input=>{await new Promise<void>((done,reject)=>{const onData=(chunk:Buffer)=>{for(const line of String(chunk).split('\n')){try{const message=JSON.parse(line);if('handover'in message){child.stdout.off('data',onData);clearTimeout(watchdog);message.handover?done():reject(Error('Fixture owner handover failed'));}}catch{}}};const watchdog=setTimeout(()=>{child.stdout.off('data',onData);reject(Error('Fixture handover barrier expired'));},Math.max(0,info.timeout)*.8);child.stdout.on('data',onData);child.stdin.write(JSON.stringify({operation:'transfer',...input})+'\n');});} });
        }
        finally {
            clearTimeout(timer);
            await database?.close();
            const exited = new Promise<void>(done => {
                if (child.exitCode !== null)
                    done();
                else
                    child.once('exit', () => done());
            });
            child.stdin.end();
            await exited;
            if (child.exitCode)
                throw Error('Browser fixture cleanup failed; inspect its ignored recovery receipt');
        }
    } });
export { expect };
export async function signIn(page: Page, origin: string, username = 'member', overwatch = false, database?: DatabaseAdapter) {
    await page.goto(origin + (overwatch ? itCredentials.loginPath : '/sign-in'));
    await page.getByLabel('Username', { exact: true }).fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    if (overwatch) {
        if (!database)
            throw Error('IT test database required');
        const [{ now }] = await database.execute<{
            now: string | Date;
        }>('SELECT clock_timestamp() AS now');
        await page.getByLabel('IT secret', { exact: true }).fill(itCredentials.loginSecret);
        await page.getByLabel('Authenticator code').fill(new TOTP({ secret: Secret.fromBase32(itCredentials.totpSecret), algorithm: 'SHA1', digits: 6, period: 30 }).generate({ timestamp: new Date(now).getTime() }));
    }
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: overwatch ? 'IT dashboard' : 'News', exact: true })).toBeVisible();
}
