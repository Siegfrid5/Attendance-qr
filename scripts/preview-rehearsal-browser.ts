// Node Playwright subprocess. Its stdin carries cookies/bypass in memory, never in argv or traces.
import { chromium, expect } from '../e2e/lib/playwright.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export interface RehearsalBrowserInput {
    origin: string;
    bypass: string;
    cookies: Array<[
        string,
        string
    ]>;
}
export async function verifyRehearsalBrowser(input: RehearsalBrowserInput) {
    const origin = new URL(input.origin);
    if (origin.protocol !== 'https:' || origin.hostname.endsWith('.vercel.app') === false)
        throw Error('Invalid rehearsal origin');
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ permissions: [] });
        try {
            await context.route('**/*', route => new URL(route.request().url()).origin === input.origin ? route.continue({ headers: { ...route.request().headers(), 'x-vercel-protection-bypass': input.bypass } }) : route.continue());
            await context.addCookies(input.cookies.map(([name, value]) => ({ name, value, url: input.origin, httpOnly: true, secure: true, sameSite: 'Lax' as const })));
            const page = await context.newPage();
            page.setDefaultTimeout(30000);
            await page.goto(input.origin + '/overwatch', { waitUntil: 'domcontentloaded' });
            await expect(page.getByRole('heading', { name: 'IT dashboard', exact: true })).toBeVisible();
            await page.getByRole('button', { name: 'Logs', exact: true }).click();
            await expect(page.getByRole('heading', { name: 'Audit log', exact: true })).toBeVisible();
            return { contexts: 1, passed: true, traces: false };
        }
        finally {
            await context.close();
        }
    }
    finally {
        await browser.close();
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin)
            chunks.push(Buffer.from(chunk));
        console.log(JSON.stringify(await verifyRehearsalBrowser(JSON.parse(Buffer.concat(chunks).toString('utf8')) as RehearsalBrowserInput)));
    }
    catch {
        console.log(JSON.stringify({ passed: false, error: 'Isolated rehearsal browser failed; sensitive details withheld' }));
        process.exitCode = 1;
    }
}
