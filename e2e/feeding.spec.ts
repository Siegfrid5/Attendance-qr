import { test, expect } from './fixtures.ts';
import type { Page } from './lib/playwright.ts';
import { BarcodeFormat, EncodeHintType, QRCodeWriter } from '@zxing/library';

test.use({ overwatchProfile: 'feeding' });

async function signIn(page: Page, origin: string, username: string, password: string): Promise<void> {
    await page.goto(origin + '/feeding');
    await expect(page.getByRole('heading', { name: 'Login' })).toBeVisible();
    await page.getByLabel('Username', { exact: true }).fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

async function openLunch(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'Scanning station mode' }).click();
    const scan = page.getByRole('button', { name: 'Scan card or wristband' });
    await expect(scan).toBeDisabled();
    await page.getByRole('combobox', { name: 'Distribution round' }).selectOption({ label: 'Lunch' });
    await scan.click();
}

async function addSuggestedFood(page: Page, search: string, option: string): Promise<void> {
    await page.getByRole('textbox', { name: 'Food given' }).fill(search);
    await page.getByRole('button', { name: option, exact: true }).click();
}

test('staff set up a program and record itemized handouts on and offline', async ({ page, browser, site }) => {
    test.setTimeout(90_000);
    const feedingAdmin = site.feedingAdmin;
    if (!feedingAdmin) throw new Error('Feeding browser fixture credentials are required');
    const password = crypto.randomUUID();
    page.setDefaultTimeout(9000);
    expect((await page.request.get(site.origin + '/api/modules')).status()).toBe(401);
    expect((await page.request.get(site.origin + '/feeding')).headers()['permissions-policy']).toContain('camera=(self)');
    expect((await page.request.get(site.origin + '/feeding.webmanifest')).status()).toBe(200);
    expect((await page.request.get(site.origin + '/feeding-sw.js')).headers()['cache-control']).toBe('no-cache');

    const officerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    officerContext.setDefaultTimeout(9000);
    try {
        await signIn(page, site.origin, feedingAdmin.username, feedingAdmin.password);
        await expect(page.getByRole('heading', { name: 'Program dashboard' })).toBeVisible();
        const date = new Date(), today = date.toISOString().slice(0, 10);
        const tomorrow = new Date(date.getTime() + 86_400_000).toISOString().slice(0, 10);
        await page.getByRole('button', { name: 'New program' }).click();
        await page.getByLabel('Program name').fill('Pilot distribution');
        await page.getByLabel('Program timezone').fill('UTC');
        await page.getByLabel('First service date').fill(today);
        await page.getByLabel('Last service date').fill(tomorrow);
        await page.getByRole('button', { name: 'Create program' }).click();
        await expect(page.getByRole('heading', { name: 'Pilot distribution' })).toBeVisible();
        await expect(page.getByText('No officers assigned', { exact: true })).toBeVisible();

        const overview = page.getByRole('button', { name: 'Back to program', exact: true });
        await page.getByRole('button', { name: 'Manage schedule' }).click();
        for (const round of ['Lunch', 'Snack']) {
            await page.getByLabel('Round name').fill(round);
            await page.getByRole('button', { name: 'Add round' }).click();
            await expect(page.getByText('Round scheduled.')).toBeVisible();
        }
        await overview.click();
        await expect(page.getByText('2 rounds scheduled')).toBeVisible();
        await page.getByRole('button', { name: 'Assign an officer' }).click();
        await page.getByRole('button', { name: 'Create an officer account' }).click();
        await page.getByLabel('Username', { exact: true }).fill('station-officer');
        await page.getByLabel('Initial password').fill(password);
        await page.getByRole('button', { name: 'Create officer and return to assignment' }).click();
        await expect(page.getByRole('combobox', { name: 'Officer' })).toHaveValue('station-officer');
        await page.getByRole('button', { name: 'Assign officer to this program' }).click();
        await expect(page.getByText('station-officer assigned.')).toBeVisible();
        await overview.click();

        await page.getByRole('button', { name: 'Manage food suggestions' }).click();
        for (const [name, unit] of [['Rice', 'pack'], ['Milk', 'bottle'], ['Bread roll', 'pack']]) {
            await page.getByLabel('Food name').fill(name);
            await page.getByRole('combobox', { name: 'Unit', exact: true }).selectOption(unit);
            await page.getByRole('button', { name: 'Add food suggestion' }).click();
            await expect(page.getByText(name + ' · ' + unit, { exact: true })).toBeVisible();
        }
        await overview.click();
        await page.getByRole('button', { name: 'Manage participants' }).click();
        await expect(page.getByText('Select at least one participant to download labels.')).toBeVisible();
        await page.getByLabel('Name to print on the label').fill('María Santos');
        await page.getByRole('button', { name: 'Register participant' }).click();
        const issued = page.getByRole('region', { name: 'Registration complete' }).locator('strong');
        await expect(issued).toHaveText(/^FP-\d+$/);
        const publicId = (await issued.textContent())!;
        const single = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download wristband (PDF)', exact: true }).click();
        expect((await single).suggestedFilename()).toBe('feeding-wristband.pdf');
        await page.getByRole('button', { name: 'Register another participant' }).click();
        await page.getByLabel('Name to print on the label').fill('Ana Rivera');
        await page.getByRole('button', { name: 'Register participant' }).click();
        await expect(page.getByText('2 wristbands · 1 A4 page · 1 participant per row')).toBeVisible();
        await page.getByText('Adjust dimensions for your stock', { exact: true }).click();
        await expect(page.getByLabel('Rows', { exact: true })).toHaveValue('7');
        await expect(page.getByLabel('Label height (mm)', { exact: true })).toHaveValue('37');
        await expect(page.getByLabel('Columns', { exact: true })).toHaveCount(0);
        const batch = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download 2 wristbands (PDF)' }).click();
        expect((await batch).suggestedFilename()).toBe('feeding-wristband.pdf');
        await overview.click();
        await expect(page.getByText('PDF downloaded', { exact: true })).toBeVisible();

        const phone = await officerContext.newPage();
        await signIn(phone, site.origin, 'station-officer', password);
        await phone.getByRole('button', { name: 'Open phone setup' }).click();
        await phone.getByLabel('Device label').fill('Lunch station phone');
        await openLunch(phone);
        await expect(phone.getByText('Enter the ID printed on the card or wristband.')).toBeVisible();
        await phone.getByLabel('Printed ID').fill(publicId);
        await phone.getByRole('button', { name: 'Find participant' }).click();
        await expect(phone.getByRole('heading', { name: 'María Santos' })).toBeVisible();
        await expect(phone.getByRole('button', { name: 'Record handout', exact: true })).toBeDisabled();
        await addSuggestedFood(phone, 'ric', 'Rice · pack');
        await expect(phone.getByRole('button', { name: 'Record 1 pack of rice' })).toBeEnabled();
        await phone.getByRole('button', { name: 'Add one pack of Rice' }).click();
        await expect(phone.getByRole('button', { name: 'Record 2 packs of rice' })).toBeEnabled();
        await phone.getByRole('button', { name: 'Add another food' }).click();
        await phone.getByRole('textbox', { name: 'Food given' }).fill('mil');
        await expect(phone.getByRole('button', { name: 'Record 2 packs of rice' })).toBeDisabled();
        await phone.getByRole('button', { name: 'Milk · bottle', exact: true }).click();
        await phone.getByRole('button', { name: 'Record handout (2 food types)' }).click();
        await expect(phone.getByRole('heading', { name: 'Recorded for María Santos — 2 packs of rice and 1 bottle of milk.' })).toBeVisible();
        await expect(phone.getByText('Sent', { exact: true })).toBeVisible();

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
        await openLunch(reopened);
        await expect(reopened.getByRole('heading', { name: 'Earlier handouts this round' })).toBeVisible();
        await expect(reopened.getByText('Rice · 2 packs, Milk · 1 bottle')).toBeVisible();
        await reopened.getByRole('textbox', { name: 'Food given' }).fill('Bread');
        await reopened.getByRole('button', { name: 'Use “Bread”' }).click();
        await reopened.getByRole('combobox', { name: 'Unit', exact: true }).selectOption('piece');
        await reopened.getByRole('button', { name: 'Add food', exact: true }).click();
        await reopened.getByRole('spinbutton', { name: 'Quantity of Bread in pieces' }).fill('2');
        const recordBread = reopened.getByRole('button', { name: 'Record 2 pieces of bread' });
        await expect(recordBread).toBeDisabled();
        await reopened.getByRole('checkbox', { name: 'Confirm this is an additional serving.' }).check();
        await reopened.evaluate(() => {
            const flags = window as Window & { failOutboxWrite?: boolean };
            flags.failOutboxWrite = true;
            const add = IDBObjectStore.prototype.add;
            IDBObjectStore.prototype.add = function (value, key) {
                if (flags.failOutboxWrite && this.name === 'outbox') throw new DOMException('Fixture storage limit', 'QuotaExceededError');
                return add.call(this, value, key);
            };
        });
        await recordBread.click();
        await expect(reopened.getByRole('alert')).toContainText('Could not save on this phone');
        await expect(reopened.getByText('1 receipt waiting to send', { exact: true })).toBeVisible();
        await reopened.evaluate(() => { (window as Window & { failOutboxWrite?: boolean }).failOutboxWrite = false; });
        await recordBread.click();
        await expect(reopened.getByText('Saved on this phone. You can scan the next participant.')).toBeVisible();
        await expect(reopened.getByText('2 receipts waiting to send', { exact: true })).toBeVisible();
        await reopened.reload();
        await expect(reopened.getByText('2 receipts waiting to send', { exact: true })).toBeVisible();
        await officerContext.setOffline(false);
        await expect(reopened.getByText('0 receipts waiting to send', { exact: true })).toBeVisible();

        await page.getByRole('button', { name: 'View report' }).click();
        const report = page.getByRole('region', { name: 'Program report' });
        await expect(page.locator('tbody tr')).toHaveCount(4);
        await expect(report.getByText('Unique people served').locator('..')).toHaveText('Unique people served1');
        await expect(report.getByText('Handouts', { exact: true }).locator('..')).toHaveText('Handouts2');
        await expect(report.getByText('2 pieces', { exact: true })).toBeVisible();
        await page.getByRole('checkbox', { name: 'Unmatched food names' }).check();
        await page.getByRole('button', { name: 'Filter log' }).click();
        await expect(page.locator('tbody tr')).toHaveCount(1);
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await page.getByRole('combobox', { name: 'Decision' }).selectOption('match');
        await page.getByRole('combobox', { name: 'Standard food' }).selectOption({ label: 'Bread roll · pack' });
        await page.getByLabel('Reason', { exact: true }).fill('Matched to stock label');
        await page.getByRole('button', { name: 'Save review' }).click();
        await expect(report.getByText('Bread roll', { exact: true }).locator('..')).toHaveText('Bread roll2 pieces');
        await expect(page.locator('tbody tr')).toHaveCount(0);

        await overview.click();
        await page.getByRole('button', { name: 'Manage program' }).click();
        await page.getByRole('button', { name: 'End program', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'End Pilot distribution now?' })).toBeVisible();
        await page.getByRole('button', { name: 'Keep program open' }).click();
        await page.getByRole('button', { name: 'End program', exact: true }).click();
        await page.getByRole('button', { name: 'End program now' }).click();
        await page.getByRole('button', { name: 'View report' }).click();
        await expect(report.getByText('Finished', { exact: true })).toBeVisible();
        await expect(report.getByText(tomorrow, { exact: true })).toHaveCount(0);
        await page.evaluate(() => { window.print = () => { document.body.dataset.reportPrinted = 'yes'; }; });
        await page.getByRole('button', { name: 'Print report' }).click();
        await expect(page.locator('body')).toHaveAttribute('data-report-printed', 'yes');
        await page.emulateMedia({ media: 'print' });
        await expect(report).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Distribution log' })).toBeHidden();
        await page.emulateMedia({ media: 'screen' });

        await reopened.getByRole('button', { name: 'Sync now' }).click();
        await expect(reopened.getByText(/Program ended .* earlier receipts/)).toBeVisible();
        await expect(reopened.getByRole('button', { name: 'Scanning station mode' })).toBeDisabled();
        await officerContext.setOffline(true);
        await reopened.clock.setSystemTime(new Date(date.getTime() + 3 * 86_400_000));
        await reopened.reload();
        await expect(reopened.getByRole('heading', { name: 'Login' })).toBeVisible();

        await page.getByRole('button', { name: 'Program dashboard', exact: true }).click();
        await expect(page.getByRole('button', { name: /Pilot distribution/ })).toContainText('Finished');
        await page.getByRole('button', { name: 'New program' }).click();
        await page.getByLabel('Program name').fill('Next distribution');
        await page.getByLabel('First service date').fill(tomorrow);
        await page.getByLabel('Last service date').fill(tomorrow);
        await page.getByRole('button', { name: 'Create program' }).click();
        await page.getByRole('button', { name: 'Manage participants' }).click();
        await page.getByRole('button', { name: 'Already has an ID' }).click();
        await page.getByLabel('Printed participant ID').fill(publicId);
        await page.getByRole('button', { name: 'Add to this program' }).click();
        await expect(page.getByText('María Santos added to this program · ' + publicId)).toBeVisible();
        await page.getByRole('button', { name: 'Staff accounts', exact: true }).click();
        await page.getByRole('button', { name: 'Suspend station-officer', exact: true }).click();
        await expect(page.getByText(/This signs them out and removes their access to every assigned program/)).toBeVisible();
        await page.getByRole('button', { name: 'Suspend account', exact: true }).click();
        await expect(page.getByText('Suspended', { exact: true })).toBeVisible();
    } finally { await officerContext.close(); }
});
