import { test, expect } from './fixtures.ts';
import type { Page } from './lib/playwright.ts';
import { BarcodeFormat, EncodeHintType, QRCodeWriter } from '@zxing/library';

test.use({ overwatchProfile: 'feeding' });

async function signIn(page: Page, origin: string, username: string, password: string): Promise<void> {
    await page.goto(origin);
    await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();
    await page.getByLabel('Username', { exact: true }).fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.waitForURL(origin + '/feeding');
}
async function createStaff(page: Page, username: string, role: 'admin' | 'member', password: string): Promise<void> {
    await page.getByRole('button', { name: 'Accounts', exact: true }).click();
    await page.getByLabel('Username', { exact: true }).fill(username);
    await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption(role);
    await page.getByLabel('Initial password').fill(password);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText(username, { exact: true })).toBeVisible();
    await expect(page.getByLabel('Initial password')).toHaveValue('');
}
async function lookup(page: Page, publicId: string): Promise<void> {
    await page.getByRole('button', { name: 'New QR scan' }).click();
    await page.getByLabel('Printed ID').fill(publicId);
    await page.getByRole('button', { name: 'Look up ID' }).click();
    await expect(page.getByRole('heading', { name: 'Meal history' })).toBeVisible();
}

test('admins provision staff and print, then the officer restarts offline and syncs a serving', async ({ page, browser, site }) => {
    test.setTimeout(70_000);
    const feedingAdmin = site.feedingAdmin;
    if (!feedingAdmin) throw new Error('Feeding browser fixture credentials are required');
    const shiftPassword = crypto.randomUUID();
    page.setDefaultTimeout(8000);
    expect((await page.request.get(site.origin + '/api/modules')).status()).toBe(401);
    expect((await page.request.get(site.origin + '/feeding')).headers()['permissions-policy']).toContain('camera=(self)');
    expect((await page.request.get(site.origin + '/feeding.webmanifest')).status()).toBe(200);
    expect((await page.request.get(site.origin + '/feeding-sw.js')).headers()['cache-control']).toBe('no-cache');
    await signIn(page, site.origin, feedingAdmin.username, feedingAdmin.password);
    await createStaff(page, 'shift-admin', 'admin', shiftPassword);
    const adminContext = await browser.newContext();
    const secondAdmin = await adminContext.newPage();
    const officerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    adminContext.setDefaultTimeout(8000);
    officerContext.setDefaultTimeout(8000);
    try {
        await signIn(secondAdmin, site.origin, 'shift-admin', shiftPassword);
        await createStaff(secondAdmin, 'station-officer', 'member', shiftPassword);
        const date = new Date(), today = date.toISOString().slice(0,10);
        const tomorrow = new Date(date.getTime() + 86_400_000).toISOString().slice(0,10);
        await secondAdmin.getByRole('button',{name:'Program setup',exact:true}).click();
        await secondAdmin.getByLabel('Program name').fill('Pilot distribution');
        await secondAdmin.getByLabel('Program timezone').fill('UTC');
        await secondAdmin.getByLabel('First service date').fill(today);
        await secondAdmin.getByLabel('Last service date').fill(tomorrow);
        await secondAdmin.getByRole('button',{name:'Create program'}).click();
        await expect(secondAdmin.getByRole('heading',{name:'Meal sessions'})).toBeVisible();
        await secondAdmin.getByLabel('Meal name').fill('Lunch');
        await secondAdmin.getByRole('button',{name:'Add meal'}).click();
        await expect(secondAdmin.getByText('Meal scheduled.')).toBeVisible();
        await secondAdmin.getByRole('combobox',{name:'Officer',exact:true}).selectOption('station-officer');
        await secondAdmin.getByRole('button',{name:'Save officer access'}).click();
        await expect(secondAdmin.getByText('Officer access updated.')).toBeVisible();
        await secondAdmin.getByRole('button',{name:'Participants',exact:true}).click();
        await secondAdmin.getByLabel('Approved label name').fill('María Santos');
        await secondAdmin.getByRole('button',{name:'Register participant'}).click();
        const issued = secondAdmin.locator('.receipt strong');
        await expect(issued).toHaveText(/^FP-\d+$/);
        const publicId = (await issued.textContent())!;
        const pendingDownload = secondAdmin.waitForEvent('download');
        await secondAdmin.getByRole('button',{name:'Download PDF (1 selected)'}).click();
        expect((await pendingDownload).suggestedFilename()).toBe('feeding-card.pdf');
        await secondAdmin.getByLabel('Label format').selectOption('wristband');
        await secondAdmin.getByText('Adjust dimensions for your stock', { exact: true }).click();
        await expect(secondAdmin.getByLabel('Rows', { exact: true })).toHaveValue('7');
        await expect(secondAdmin.getByLabel('Label height (mm)', { exact: true })).toHaveValue('37');
        await expect(secondAdmin.getByLabel('Columns', { exact: true })).toHaveCount(0);
        const wristbandDownload = secondAdmin.waitForEvent('download');
        await secondAdmin.getByRole('button',{name:'Download PDF (1 selected)'}).click();
        expect((await wristbandDownload).suggestedFilename()).toBe('feeding-wristband.pdf');

        const phone = await officerContext.newPage();
        await signIn(phone, site.origin, 'station-officer', shiftPassword);
        await phone.getByLabel('Device label').fill('Lunch station phone');
        await phone.getByRole('button',{name:'Prepare offline'}).click();
        await expect(phone.getByText('Ready offline',{exact:true})).toBeVisible();
        await phone.getByRole('button', { name: 'New QR scan' }).click();
        await expect(phone.getByText('Camera unavailable. Enter the printed ID below.')).toBeVisible();
        await phone.getByLabel('Printed ID').fill(publicId);
        await phone.getByRole('button', { name: 'Look up ID' }).click();
        await expect(phone.getByRole('heading', { name: 'Meal history' })).toBeVisible();
        await phone.getByRole('button',{name:'Cancel handover'}).click();
        await lookup(phone, publicId);
        await phone.getByRole('button',{name:'Confirm food given'}).click();
        await expect(phone.getByRole('heading',{name:'Saved on this phone'})).toBeVisible();
        await expect(phone.getByText('0 pending',{exact:true})).toBeVisible();

        await officerContext.setOffline(true);
        await phone.close();
        const reopened = await officerContext.newPage();
        const qr = new QRCodeWriter().encode('Feeding Program / ' + publicId + ' / María Santos', BarcodeFormat.QR_CODE, 1, 1,
            new Map([[EncodeHintType.CHARACTER_SET, 'UTF-8']]));
        const pixels = Array.from({ length: qr.getHeight() }, (_, y) => Array.from({ length: qr.getWidth() }, (_, x) => qr.get(x, y)));
        await reopened.addInitScript(matrix => {
            navigator.mediaDevices.getUserMedia = async () => {
                const canvas = document.createElement('canvas');
                canvas.width = 640; canvas.height = 480;
                const context = canvas.getContext('2d')!;
                const stream = canvas.captureStream(15);
                const timer = setInterval(() => {
                    if (stream.getVideoTracks()[0].readyState === 'ended') { clearInterval(timer); return; }
                    context.fillStyle = '#fff'; context.fillRect(0, 0, 640, 480);
                    context.fillStyle = '#000';
                    matrix.forEach((row, y) => row.forEach((dark, x) => { if (dark) context.fillRect(115 + x * 12, 35 + y * 12, 12, 12); }));
                }, 60);
                return stream;
            };
        }, pixels);
        await reopened.goto(site.origin + '/feeding');
        await expect(reopened.getByText('Ready offline',{exact:true})).toBeVisible();
        await reopened.getByRole('button', { name: 'New QR scan' }).click();
        await expect(reopened.getByRole('heading', { name: 'Meal history' })).toBeVisible();
        await expect(reopened.getByText('Lunch · 1 package')).toBeVisible();
        await expect(reopened.getByRole('button',{ name:'Confirm food given' })).toBeDisabled();
        await reopened.getByRole('checkbox',{ name:/another actual serving/ }).check();
        await reopened.evaluate(() => {
            const flags = window as Window & { failOutboxWrite?: boolean };
            flags.failOutboxWrite = true;
            const add = IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add = function (value, key) {
                if (flags.failOutboxWrite && this.name === 'outbox') throw new DOMException('Fixture storage limit', 'QuotaExceededError');
                return add.call(this, value, key);
            };
        });
        await reopened.getByRole('button',{name:'Confirm food given'}).click();
        await expect(reopened.getByRole('alert')).toContainText('Could not save on this phone');
        await expect(reopened.getByText('1 pending',{exact:true})).toBeVisible();
        await reopened.evaluate(() => { (window as Window & { failOutboxWrite?: boolean }).failOutboxWrite = false; });
        await reopened.getByRole('button',{name:'Confirm food given'}).click();
        await expect(reopened.getByText('2 pending',{exact:true})).toBeVisible();
        await reopened.reload();
        await expect(reopened.getByText('2 pending',{exact:true})).toBeVisible();
        await officerContext.setOffline(false);
        await expect(reopened.getByText('0 pending',{exact:true})).toBeVisible();
        await secondAdmin.getByRole('button',{name:'Distribution log',exact:true}).click();
        await expect(secondAdmin.getByText('Repeat serving to review')).toHaveCount(2);
        await expect(secondAdmin.locator('tbody tr')).toHaveCount(5);
        await officerContext.setOffline(true);
        await reopened.clock.setSystemTime(new Date(date.getTime() + 3 * 86_400_000));
        await reopened.reload();
        await expect(reopened.getByRole('heading',{name:'Login'})).toBeVisible();
        await expect(reopened.getByText('Ready offline',{exact:true})).toHaveCount(0);
    } finally { await officerContext.close(); await adminContext.close(); }
});
