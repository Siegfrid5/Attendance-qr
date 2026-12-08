import { CompactEncrypt, compactVerify, importJWK } from 'jose';
import { api, ApiError } from '../../../client/src/api/client.ts';
import { EVENT_BATCH_SIZE, FEEDING_API } from './contracts.ts';
import type { DeltaPage, EventInput, Preparation, UploadOutcome } from './contracts.ts';
import type { Staff } from './auth.ts';
import { activateWorkspace, applyPage, byCaptureOrder, getWorkspace, probeStorage, queueForOfficer, recordAcknowledgments, saveLocal, stagePage } from './storage.ts';
import type { Queued, Workspace } from './storage.ts';

const programPath = (programId: string): string => FEEDING_API + '/programs/' + programId;
export const sealBody = ({ id, ciphertext }: Queued): { id: string; ciphertext: string } => ({ id, ciphertext });

async function verifyingWorker(): Promise<void> {
    if (!navigator.serviceWorker) throw new Error('Open this app over HTTPS in a supported browser');
    const registration = await navigator.serviceWorker.register('/feeding-sw.js', { scope: '/', updateViaCache: 'none' });
    if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve, reject) => {
            const timer = window.setTimeout(() => reject(new Error('Scanner files did not finish downloading. Reopen the app and prepare again.')), 15000);
            navigator.serviceWorker.addEventListener('controllerchange', () => { window.clearTimeout(timer); resolve(); }, { once: true });
        });
    }
    const worker = navigator.serviceWorker.controller ?? registration.active;
    if (!worker) throw new Error('The scanner service worker is unavailable');
    await new Promise<void>((resolve, reject) => {
        const channel = new MessageChannel();
        const timer = window.setTimeout(() => { channel.port1.close(); reject(new Error('Offline scanner files could not be verified')); }, 5000);
        channel.port1.onmessage = ({ data }) => {
            window.clearTimeout(timer);
            channel.port1.close();
            if (data?.ready === true) resolve();
            else reject(new Error('Scanner files are incomplete. Reopen online and prepare again.'));
        };
        worker.postMessage('feeding:check', [channel.port2]);
    });
}

export async function validWorkspace(workspace: Workspace): Promise<boolean> {
    try {
        const key = await importJWK(workspace.signingKey, 'ES256');
        const checked = await compactVerify(workspace.grant, key, { algorithms: ['ES256'] });
        if (checked.protectedHeader.typ !== 'feeding-offline-v1') return false;
        const grant = workspace.scope;
        if (new TextDecoder().decode(checked.payload) !== JSON.stringify(grant)) return false;
        const current = Date.now() + workspace.clockDifference;
        return grant.version === 1 && grant.programId === workspace.program.id
            && current >= Math.max(grant.issuedAt - 60_000, workspace.lastClock - 60_000) && current < grant.expiresAt;
    } catch { return false; }
}

async function delta(programId: string, after: string, through?: string): Promise<DeltaPage> {
    const params = new URLSearchParams({ after });
    if (through !== undefined) params.set('through', through);
    const response = await api<DeltaPage>(programPath(programId) + '/changes?' + params, 'GET', undefined, undefined, AbortSignal.timeout(10000));
    if (!response.complete && response.next === after) throw new Error('The download was incomplete. Prepare this phone again.');
    return response;
}

export async function preparePhone(actor: Staff, programId: string, label: string): Promise<Workspace> {
    await probeStorage();
    await verifyingWorker();
    await api(FEEDING_API + '/devices', 'POST', { label, remember: false });
    const data = await api<Preparation>(programPath(programId) + '/prepare', 'POST', {});
    const clock = Date.parse(data.serverTime);
    const workspace: Workspace = { ...data, snapshotId: crypto.randomUUID(), officer: actor.username, lastSync: '', cursor: '0',
        clockDifference: clock - Date.now(), lastClock: clock };
    if (data.scope.officerUid !== actor.uid || !await validWorkspace(workspace))
        throw new Error('Offline authorization is unavailable for this account');
    for (;;) {
        const page = await delta(programId, workspace.cursor, data.checkpoint);
        await stagePage(workspace.snapshotId, page);
        workspace.program = page.program;
        workspace.cursor = page.next;
        if (page.complete) break;
    }
    workspace.lastSync = new Date().toISOString();
    await activateWorkspace(workspace);
    return workspace;
}

export async function capture(workspace: Workspace, event: EventInput): Promise<void> {
    if (!await validWorkspace(workspace)) throw new Error('Offline access expired. Connect and prepare again.');
    const encryptionKey = await importJWK(workspace.queueKey, 'RSA-OAEP-256');
    const ciphertext = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify({ grant: workspace.grant, event })))
        .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' }).encrypt(encryptionKey);
    await saveLocal(workspace, event, ciphertext);
}

export async function refreshHistory(workspace: Workspace): Promise<void> {
    let through: string | undefined;
    for (;;) {
        const current = await getWorkspace();
        if (current?.snapshotId !== workspace.snapshotId) return;
        const page = await delta(current.program.id, current.cursor, through);
        if (!await applyPage(current, page) || page.complete) return;
        through = page.through;
    }
}

export async function syncOfficer(officerUid: string): Promise<void> {
    const waiting = await queueForOfficer(officerUid);
    let workspace = await getWorkspace();
    if (workspace?.scope.officerUid !== officerUid) workspace = undefined;
    const programs = new Set(waiting.map(row => row.programId));
    if (workspace) programs.add(workspace.program.id);
    let failures: unknown;
    for (const programId of programs) {
        try {
            const items = waiting.filter(item => item.programId === programId && !item.held).sort(byCaptureOrder);
            for (let index = 0; index < items.length; index += EVENT_BATCH_SIZE) {
                const batch = items.slice(index, index + EVENT_BATCH_SIZE);
                const acknowledgments = await api<UploadOutcome[]>(programPath(programId) + '/events', 'POST', batch.map(sealBody), undefined, AbortSignal.timeout(15000));
                await recordAcknowledgments(batch, acknowledgments);
            }
            if (workspace?.program.id === programId) await refreshHistory(workspace);
            const pending = (await queueForOfficer(officerUid)).filter(entry => entry.programId === programId).length;
            await api(programPath(programId) + '/status', 'POST', { pending }, undefined, AbortSignal.timeout(10000));
        } catch (error) {
            if (error instanceof ApiError && (error.status === 401 || error.status === 403 && workspace?.program.id === programId)) throw error;
            failures ??= error;
        }
    }
    if (failures) throw failures;
}
