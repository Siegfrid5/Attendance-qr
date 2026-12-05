// Real browser acceptance on isolated local Postgres and actual private disk storage.
import { test, expect, signIn } from './fixtures.ts';
import { png, MEMBER, IT } from '../tests/helpers/phase4.ts';
import { officeZip } from '../tests/helpers/office.ts';

test('failed logout preserves the session; successful logout removes private history and drafts', async ({ page, site }) => {
    await signIn(page, site.origin);
    await page.getByRole('button', { name: 'New post', exact: true }).click();
    await page.getByLabel('Content', { exact: true }).fill('Private previous content');
    await page.getByRole('button', { name: 'Save post', exact: true }).click();
    await expect(page.locator('article.post')).toContainText('Private previous content');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Content', { exact: true }).fill('Private current content');
    await page.getByRole('button', { name: 'Save post', exact: true }).click();
    await expect(page.locator('article.post')).toContainText('Private current content');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Version history' })).toContainText('Private previous content');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Content', { exact: true }).fill('Private unsaved draft');
    await page.route('**/api/auth/logout', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TEMPORARILY_UNAVAILABLE', message: 'Retry logout' } }) }), { times: 1 });
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Retry logout');
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    await expect(page.getByLabel('Content', { exact: true })).toHaveValue('Private unsaved draft');
    expect((await site.database.execute<{ count: number }>('SELECT count(*)::integer AS count FROM sessions WHERE account_uid=$1 AND revoked_at IS NULL', [MEMBER]))[0].count).toBe(1);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Version history' })).toHaveCount(0);
    await expect(page.getByLabel('Content', { exact: true })).toHaveCount(0);
    await expect(page.locator('article.post')).toHaveCount(0);
    expect((await site.database.execute<{ count: number }>('SELECT count(*)::integer AS count FROM sessions WHERE account_uid=$1 AND revoked_at IS NULL', [MEMBER]))[0].count).toBe(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'News', exact: true })).toBeVisible();
    // Public browsing can resume with a guest session after logout.
    await expect(page.getByRole('button', { name: 'Sign out everywhere', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'New post', exact: true })).toHaveCount(0);
    await expect(page.getByText('Private previous content', { exact: true })).toHaveCount(0);
});
test('public news and guest capacity preserve sign-in without creating more identities', async ({ page, browser, site }) => {
    await page.goto(site.origin);
    await expect(page.getByRole('heading', { name: /Parts that fit/ })).toBeVisible();
    await page.getByRole('link', { name: 'Explore news' }).click();
    await expect(page.getByText('No visible posts yet.')).toBeVisible();
    const other = await browser.newContext();
    try {
        const visitor = await other.newPage();
        await visitor.goto(site.origin + '/news');
        await expect(visitor.getByText('No visible posts yet.')).toBeVisible();
        expect((await site.database.execute('SELECT count(*)::integer AS count FROM sessions WHERE account_uid IS NULL'))[0].count).toBe(1);
        await signIn(visitor, site.origin);
        expect((await site.database.execute('SELECT count(*)::integer AS count FROM sessions WHERE account_uid=$1', [MEMBER]))[0].count).toBe(1);
    }
    finally {
        await other.close();
    }
});
test('member edits have history, stale conflicts, soft delete and restoration', async ({ page, site }) => {
    await signIn(page, site.origin);
    await page.getByRole('button', { name: 'New post', exact: true }).click();
    await page.getByLabel('Content', { exact: true }).fill('First version <script>literal text</script>');
    await page.getByLabel('Visibility', { exact: true }).selectOption('module');
    await page.getByRole('button', { name: 'Save post', exact: true }).click();
    await expect(page.locator('article.post').getByText('First version <script>literal text</script>', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Content', { exact: true }).fill('Second version');
    await page.getByRole('button', { name: 'Save post', exact: true }).click();
    await expect(page.locator('article.post').getByText('Second version', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Version history' })).toBeVisible();
    await page.getByRole('button', { name: /Restore version/ }).click();
    await expect(page.getByRole('heading', { name: 'Version history' })).toHaveCount(0);
    await expect(page.locator('article.post').getByText('First version <script>literal text</script>', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await site.database.execute("UPDATE posts SET revision=revision+1 WHERE creator_uid=$1", [MEMBER]);
    await page.getByLabel('Content', { exact: true }).fill('Stale edit');
    await page.getByRole('button', { name: 'Save post', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('revision conflict');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.reload();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Soft delete', exact: true }).click();
    await expect(page.getByText('No visible posts yet.')).toBeVisible();
    await page.getByLabel('Include deleted posts you can edit').check();
    await page.getByRole('button', { name: 'Restore post', exact: true }).click();
    await expect(page.locator('article.post').getByText('First version <script>literal text</script>', { exact: true })).toBeVisible();
});
test('admin account UI is delegated and cannot access IT logs', async ({ page, site }) => { await signIn(page, site.origin, 'admin'); await page.getByRole('link', { name: 'Admin', exact: true }).click(); await page.getByRole('button', { name: 'Accounts', exact: true }).click(); await expect(page.getByRole('cell', { name: 'IT', exact: true })).toHaveCount(0); await page.getByRole('button', { name: 'Create account', exact: true }).click(); await page.getByLabel('Account username', { exact: true }).fill('browser-created'); await page.getByLabel('Account password', { exact: true }).fill('Browser fixture password!'); await page.getByRole('button', { name: 'Save account', exact: true }).click(); await expect(page.getByRole('cell', { name: 'browser-created', exact: true })).toBeVisible(); const response = await page.request.get(site.origin + '/api/overwatch/logs'); expect(response.status()).toBe(403); });
test('IT dashboard signs in with factors, shows logs and confirms exact cleanup', async ({ page, site }) => { await signIn(page, site.origin, 'IT', true, site.database); await page.getByRole('button', { name: 'Logs', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Audit log', exact: true })).toBeVisible(); await site.database.execute("INSERT INTO posts(uid,creator_uid,module,data_type,data,visibility,deleted_at) VALUES ('browser-cleanup',$1,'news','string','\"reviewed\"','owner',clock_timestamp())", [IT]); await page.getByRole('button', { name: 'Cleanup', exact: true }).click(); await page.getByLabel('browser-cleanup', { exact: true }).check(); await page.getByRole('button', { name: 'Preview cleanup', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Exact cleanup preview' })).toBeVisible(); const confirm = page.getByRole('button', { name: 'Confirm permanent cleanup' }); await expect(confirm).toBeDisabled(); await page.getByLabel('I reviewed this exact selection and understand removal is permanent.').check(); await confirm.click(); await expect(page.getByRole('status')).toContainText('Selected data purged'); expect(await site.database.execute("SELECT uid FROM posts WHERE uid='browser-cleanup'")).toEqual([]); expect((await site.database.execute("SELECT id FROM logs WHERE action='post_purged' AND target_uid='browser-cleanup'")).length).toBe(1); });
test('signed file UI handles image PDF and modern Office and rejects invalid bytes', async ({ page, site }) => {
    await signIn(page, site.origin);
    const types = [['image', 'picture.png', 'image/png', png], ['pdf', 'paper.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.7 fixture')], ...['wordprocessingml.document', 'spreadsheetml.sheet', 'presentationml.presentation'].map((part, i) => ['office-file', ['doc.docx', 'sheet.xlsx', 'slides.pptx'][i], 'application/vnd.openxmlformats-officedocument.' + part, officeZip('application/vnd.openxmlformats-officedocument.' + part)])] as Array<[
        string,
        string,
        string,
        Uint8Array
    ]>;
    for (const [type, name, mime, bytes] of types) {
        await page.getByRole('button', { name: 'New post', exact: true }).click();
        await page.getByLabel('Data type', { exact: true }).selectOption(type);
        await page.getByLabel('File', { exact: true }).setInputFiles({ name, mimeType: mime, buffer: Buffer.from(bytes) });
        await page.getByRole('button', { name: 'Save post', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Create post', exact: true })).toHaveCount(0);
    }
    expect((await site.database.execute('SELECT uid FROM posts')).length).toBe(5);
    await page.getByRole('button', { name: 'New post', exact: true }).click();
    await page.getByLabel('Data type', { exact: true }).selectOption('image');
    await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await page.getByRole('button', { name: 'Save post', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('file type');
});
test('committed revocation expires the browser session and responsive shell remains usable', async ({ page, site }) => { await signIn(page, site.origin); await site.database.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE account_uid=$1', [MEMBER]); await page.reload(); await expect(page.getByRole('button', { name: 'New post', exact: true })).toHaveCount(0); await page.setViewportSize({ width: 390, height: 844 }); await page.goto(site.origin); await expect(page.getByRole('heading', { name: /Parts that fit/ })).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); await page.screenshot({ path: '.local/phase5-ui-mobile.png', fullPage: true }); await page.setViewportSize({ width: 1440, height: 1000 }); await page.screenshot({ path: '.local/phase5-ui-desktop.png', fullPage: true }); });

// All replacement values are disposable browser-fixture credentials.
test('host-only handover preserves the IT seat and replaces browser sign-in credentials',async({page,site})=>{
 const {createReplacementItCredentials,itCredentials,password}=await import('../tests/helpers/phase5.ts');const {TOTP,Secret}=await import('../core/lib/totp.ts');
 await signIn(page,site.origin,'IT',true,site.database);
 const next=createReplacementItCredentials(),newPassword='Browser replacement password!';
 await site.transfer({username:'replacement-owner',password:newPassword,it:next});
 await page.goto(site.origin+itCredentials.loginPath);await page.getByLabel('Username',{exact:true}).fill('IT');await page.getByLabel('Password',{exact:true}).fill(password);await page.getByLabel('IT secret',{exact:true}).fill(itCredentials.loginSecret);await page.getByLabel('Authenticator code').fill('000000');await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('alert')).toBeVisible();
 const[{now}]=await site.database.execute<{now:string|Date}>('SELECT clock_timestamp() AS now');await page.getByLabel('Username',{exact:true}).fill('replacement-owner');await page.getByLabel('Password',{exact:true}).fill(newPassword);await page.getByLabel('IT secret',{exact:true}).fill(next.loginSecret);await page.getByLabel('Authenticator code').fill(new TOTP({secret:Secret.fromBase32(next.totpSecret),algorithm:'SHA1',digits:6,period:30}).generate({timestamp:new Date(now).getTime()}));await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('heading',{name:'IT dashboard',exact:true})).toBeVisible();expect((await site.database.execute("SELECT uid FROM accounts WHERE username='replacement-owner'"))[0].uid).toBe(IT);
});

for (const profile of ['direct', 'cloudflare'] as const) {
    test.describe('remote Overwatch ' + profile, function remoteProfile(): void {
        test.use({ overwatchProfile: profile, ignoreHTTPSErrors: true });
        test('protected dashboard, files, cleanup and session expiry work through HTTPS admission', async function remoteWorkflow({ page, site }): Promise<void> {
            const [{ installation }] = await site.database.execute<{ installation: string }>('SELECT installation_id AS installation FROM overwatch_policy');
            expect((await page.request.post(site.origin + '/api/auth/login', { data: { username: 'member', password: 'irrelevant' } })).status()).toBe(404);
            expect(await site.database.execute('SELECT id FROM sessions WHERE account_uid IS NULL')).toHaveLength(0);
            if (!site.bypassOrigin) throw new Error('Remote fixture needs a protected backend address');
            expect((await page.request.get(site.bypassOrigin + '/api/auth/session')).status()).toBe(403);
            expect((await page.request.get(site.origin.replace('localhost', '127.0.0.1') + '/api/auth/session')).status()).toBe(403);
            await signIn(page, site.origin, 'IT', true, site.database);
            await expect(page.getByRole('alert')).toHaveCount(0);
            await expect(page.getByLabel('Overwatch connection')).toContainText(installation);
            await expect(page.getByLabel('Overwatch connection')).toContainText(profile === 'direct' ? 'Direct IT login' : 'Cloudflare Access');
            await page.getByRole('button', { name: 'Accounts', exact: true }).click();
            await expect(page.getByRole('button', { name: 'Edit account IT', exact: true })).toBeVisible();
            await page.getByRole('button', { name: 'Logs', exact: true }).click();
            await expect(page.getByRole('heading', { name: 'Audit log', exact: true })).toBeVisible();
            await page.goto(site.origin + '/news');
            await page.getByRole('button', { name: 'New post', exact: true }).click();
            await page.getByLabel('Data type', { exact: true }).selectOption('image');
            await page.getByLabel('File', { exact: true }).setInputFiles({ name: 'remote-picture.png', mimeType: 'image/png', buffer: Buffer.from(png) });
            await page.getByRole('button', { name: 'Save post', exact: true }).click();
            await expect(page.getByRole('heading', { name: 'Create post', exact: true })).toHaveCount(0);
            await expect(page.locator('article.post img')).toBeVisible();
            await expect.poll(async function decodedImage(): Promise<number> { return page.locator('article.post img').evaluate(function width(image): number { return image instanceof HTMLImageElement ? image.naturalWidth : 0; }); }).toBeGreaterThan(0);
            const [{ uid, revision }] = await site.database.execute<{ uid: string; revision: string }>('SELECT uid,revision::text AS revision FROM posts');
            const downloadResponse = await page.request.get(site.origin + '/api/posts/' + uid + '/download');
            const downloadJson: unknown = await downloadResponse.json();
            if (!downloadJson || typeof downloadJson !== 'object' || !('data' in downloadJson) || !downloadJson.data || typeof downloadJson.data !== 'object' || !('url' in downloadJson.data) || typeof downloadJson.data.url !== 'string') throw new Error('Expected authenticated file URL');
            expect(new URL(downloadJson.data.url).pathname).toBe('/api/overwatch/files');
            const downloaded = await page.request.get(downloadJson.data.url);
            expect(downloaded.status()).toBe(200); expect(await downloaded.body()).toEqual(Buffer.from(png));
            await site.database.execute('UPDATE posts SET deleted_at=clock_timestamp(),revision=revision+1 WHERE uid=$1 AND revision=$2', [uid, revision]);
            await page.goto(site.origin + '/overwatch');
            await page.getByRole('button', { name: 'Cleanup', exact: true }).click();
            await page.getByLabel(uid, { exact: true }).check();
            await page.getByRole('button', { name: 'Preview cleanup', exact: true }).click();
            await page.getByLabel('I reviewed this exact selection and understand removal is permanent.').check();
            await page.getByRole('button', { name: 'Confirm permanent cleanup' }).click();
            await expect(page.getByRole('status')).toContainText('Selected data purged');
            expect(await site.database.execute('SELECT uid FROM posts WHERE uid=$1', [uid])).toHaveLength(0);
            const [{ operator }] = await site.database.execute<{ operator: string | null }>("SELECT operator_ref AS operator FROM sessions WHERE role='IT'");
            if (profile === 'direct') expect(operator).toBeNull(); else expect(operator).toMatch(/^[a-f0-9]{64}$/);
            await page.setViewportSize({ width: 390, height: 844 });
            await page.reload();
            await expect(page.getByLabel('Overwatch connection')).toContainText(installation);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
            await page.screenshot({ path: '.local/overwatch-' + profile + '-mobile.png', fullPage: true });
            await page.setViewportSize({ width: 1440, height: 1000 });
            await page.screenshot({ path: '.local/overwatch-' + profile + '-desktop.png', fullPage: true });
            await site.database.execute("UPDATE sessions SET revoked_at=clock_timestamp() WHERE role='IT'");
            await page.reload();
            await expect(page.getByLabel('Overwatch connection')).toHaveCount(0);
        });
    });
}
