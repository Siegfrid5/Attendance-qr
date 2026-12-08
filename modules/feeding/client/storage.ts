import type { Change, DeltaPage, EventInput, FoodSuggestion, LedgerEvent, Meal, Participant, Preparation, ReviewEffect, SealedEvent, UploadOutcome } from './contracts.ts';

export interface Workspace extends Preparation {
    snapshotId: string;
    officer: string;
    cursor: string;
    lastSync: string;
    clockDifference: number;
    lastClock: number;
}
export interface LocalEvent { event: EventInput; officer: string; device: string; receivedAt?: string }
type SnapshotValue = Change | { kind: 'local'; row: LocalEvent };
interface SnapshotRow { snapshotId: string; key: string; value: SnapshotValue }
export interface Queued extends SealedEvent {
    officerUid: string;
    programId: string;
    kind: EventInput['kind'];
    savedAt: string;
    reason?: string;
    held?: boolean;
}
export interface LocalHistory {
    meals: Meal[];
    foods: FoodSuggestion[];
    participants: Participant[];
    handovers: LedgerEvent[];
    corrections: Map<string, ReviewEffect>;
    local: LocalEvent[];
}

const DB = 'dovetail-feeding';
const STORES = ['meta', 'snapshot', 'outbox'];
let database: Promise<IDBDatabase> | undefined;
export const workspaceMessages = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('feeding-workspace') : null;

function connect(): Promise<IDBDatabase> {
    return database ??= new Promise((resolve, reject) => {
        const attempt = indexedDB.open(DB, 1);
        attempt.onupgradeneeded = () => {
            const db = attempt.result;
            db.createObjectStore('meta');
            const snapshot = db.createObjectStore('snapshot', { keyPath: ['snapshotId','key'] });
            snapshot.createIndex('snapshotId', 'snapshotId');
            const outbox = db.createObjectStore('outbox', { keyPath: 'id' });
            outbox.createIndex('officerUid', 'officerUid');
            outbox.createIndex('programId', 'programId');
        };
        attempt.onsuccess = () => {
            const db = attempt.result;
            db.onversionchange = () => { db.close(); database = undefined; };
            resolve(db);
        };
        attempt.onerror = () => { database = undefined; reject(attempt.error); };
        attempt.onblocked = () => { database = undefined; reject(new Error('Close other copies of the app and reopen')); };
    });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}
async function transaction<T>(stores: string[], write: boolean, job: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    const db = await connect();
    const tx = write ? db.transaction(stores, 'readwrite', { durability: 'strict' }) : db.transaction(stores, 'readonly');
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Local transaction aborted'));
        tx.onerror = () => reject(tx.error ?? new Error('Local transaction failed'));
    });
    void done.catch(() => {});
    try {
        const output = await job(tx);
        await done;
        return output;
    } catch (error) {
        try { tx.abort(); } catch { /* Already closed. */ }
        throw error;
    }
}

export function getWorkspace(): Promise<Workspace | undefined> {
    return transaction(['meta'], false, tx => result(tx.objectStore('meta').get('active')));
}
export function signOutPending(): Promise<boolean> {
    return transaction(['meta'], false, async tx => !!await result(tx.objectStore('meta').get('signout')));
}
export async function completeLocalSignOut(): Promise<void> {
    await transaction(['meta'], true, async tx => { await result(tx.objectStore('meta').delete('signout')); });
}
export async function lockWorkspace(signOut = false): Promise<void> {
    await transaction(['meta','snapshot'], true, async tx => {
        const meta = tx.objectStore('meta');
        if (signOut) await result(meta.put(true, 'signout'));
        await result(meta.delete('active'));
        await result(tx.objectStore('snapshot').clear());
    });
    workspaceMessages?.postMessage('locked');
}

function rowFor(snapshotId: string, value: SnapshotValue): SnapshotRow {
    const id = value.kind === 'review' ? value.eventId : value.kind === 'participant' ? value.row.enrollmentId : value.kind === 'local' ? value.row.event.id : value.row.id;
    return { snapshotId, key: value.kind + ':' + id, value };
}
export async function probeStorage(): Promise<void> {
    await transaction(['meta'], true, async tx => {
        const store = tx.objectStore('meta'), proof = crypto.randomUUID();
        await result(store.put(proof, 'probe'));
        if (await result(store.get('probe')) !== proof) throw new Error('Local write could not be verified');
        await result(store.delete('probe'));
    });
    try { await navigator.storage?.persist?.(); } catch { /* Availability is optional. */ }
}

export async function stagePage(snapshotId: string, page: DeltaPage): Promise<void> {
    await transaction(['snapshot'], true, async tx => {
        const store = tx.objectStore('snapshot');
        await Promise.all(page.changes.map(item => result(store.put(rowFor(snapshotId, item)))));
    });
}
export async function activateWorkspace(workspace: Workspace): Promise<void> {
    await transaction(['meta','snapshot'], true, async tx => {
        const meta = tx.objectStore('meta'), snapshot = tx.objectStore('snapshot');
        if (await result(meta.get('signout'))) throw new Error('This phone was signed out');
        const old: Workspace | undefined = await result(meta.get('active'));
        if (old?.scope.officerUid === workspace.scope.officerUid && old.program.id === workspace.program.id) {
            const rows: SnapshotRow[] = await result(snapshot.index('snapshotId').getAll(old.snapshotId));
            await Promise.all(rows.filter(row => row.value.kind === 'local')
                .map(row => result(snapshot.put(rowFor(workspace.snapshotId, row.value)))));
            if (old.program.endedAt) workspace = { ...workspace, program: old.program };
        }
        await result(meta.put(workspace, 'active'));
        const keys = await result(snapshot.getAllKeys()) as [string, string][];
        await Promise.all(keys.filter(([id]) => id !== workspace.snapshotId).map(key => result(snapshot.delete(key))));
    });
}
export async function applyPage(workspace: Workspace, page: DeltaPage): Promise<boolean> {
    return transaction(['meta','snapshot'], true, async tx => {
        const meta = tx.objectStore('meta');
        const stored: Workspace | undefined = await result(meta.get('active'));
        if (stored?.snapshotId !== workspace.snapshotId || stored.cursor !== workspace.cursor) return false;
        const store = tx.objectStore('snapshot');
        await Promise.all(page.changes.map(item => result(store.put(rowFor(workspace.snapshotId, item)))));
        const program = stored.program.endedAt ? stored.program : page.program;
        await result(meta.put({ ...stored, program, cursor: page.next, lastSync: page.complete ? new Date().toISOString() : stored.lastSync }, 'active'));
        return true;
    });
}

export async function readHistory(workspace: Workspace): Promise<LocalHistory> {
    const rows: SnapshotRow[] = await transaction(['snapshot'], false, tx => result(tx.objectStore('snapshot').index('snapshotId').getAll(workspace.snapshotId)));
    const history: LocalHistory = { meals: [], foods: [], participants: [], handovers: [], corrections: new Map(), local: [] };
    for (const { value } of rows) {
        if (value.kind === 'meal') history.meals.push(value.row);
        if (value.kind === 'food' && value.row.active) history.foods.push(value.row);
        if (value.kind === 'participant') history.participants.push(value.row);
        if (value.kind === 'handover') history.handovers.push(value.row);
        if (value.kind === 'review') history.corrections.set(value.eventId, value);
        if (value.kind === 'local') history.local.push(value.row);
    }
    history.meals.sort((a, b) => a.serviceDate.localeCompare(b.serviceDate) || a.name.localeCompare(b.name));
    return history;
}

export async function saveLocal(workspace: Workspace, event: EventInput, ciphertext: string): Promise<void> {
    await transaction(STORES, true, async tx => {
        const meta = tx.objectStore('meta');
        const stored: Workspace | undefined = await result(meta.get('active'));
        const current = Date.now() + workspace.clockDifference;
        if (stored?.snapshotId !== workspace.snapshotId || current >= workspace.scope.expiresAt || current < stored.lastClock - 60_000)
            throw new Error('Preparation expired or the device clock changed. Connect to prepare again.');
        if (stored.program.endedAt) throw new Error('This program has ended. You can still sync earlier work.');
        const queued: Queued = { id: event.id, ciphertext, officerUid: workspace.scope.officerUid, programId: workspace.program.id, kind: event.kind, savedAt: event.capturedAt };
        await result(tx.objectStore('outbox').add(queued));
        await result(tx.objectStore('snapshot').put(rowFor(workspace.snapshotId, { kind: 'local', row: { event, officer: workspace.officer, device: workspace.deviceLabel } })));
        await result(meta.put({ ...stored, lastClock: Math.max(current, stored.lastClock) }, 'active'));
    });
}

export function queueForOfficer(officerUid: string): Promise<Queued[]> {
    return transaction(['outbox'], false, tx => result(tx.objectStore('outbox').index('officerUid').getAll(officerUid)));
}
export function queueForRecovery(programId: string): Promise<Queued[]> {
    return transaction(['outbox'], false, tx => result(tx.objectStore('outbox').index('programId').getAll(programId)));
}
export function byCaptureOrder(a: Queued, b: Queued): number {
    return Number(a.kind === 'handover') - Number(b.kind === 'handover') || a.savedAt.localeCompare(b.savedAt);
}

export async function recordAcknowledgments(sent: Queued[], responses: UploadOutcome[]): Promise<void> {
    await transaction(STORES, true, async tx => {
        const outbox = tx.objectStore('outbox'), snapshot = tx.objectStore('snapshot');
        const active: Workspace | undefined = await result(tx.objectStore('meta').get('active'));
        for (const reply of responses) {
            const item = sent.find(entry => entry.id === reply.id);
            if (!item) throw new Error('The server returned an unexpected receipt');
            const saved: Queued | undefined = await result(outbox.get(item.id));
            if (!saved || saved.ciphertext !== item.ciphertext) continue;
            if ('reason' in reply) {
                await result(outbox.put({ ...saved, reason: reply.reason, held: reply.outcome === 'held' }));
                continue;
            }
            if (!['accepted','already_committed'].includes(reply.outcome) || !Number.isFinite(Date.parse(reply.receivedAt))) continue;
            await result(outbox.delete(item.id));
            if (active?.scope.officerUid === item.officerUid && active.program.id === item.programId) {
                const row: SnapshotRow | undefined = await result(snapshot.get([active.snapshotId, 'local:' + item.id]));
                if (row?.value.kind === 'local') await result(snapshot.put(rowFor(active.snapshotId, {
                    kind: 'local', row: { ...row.value.row, receivedAt: reply.receivedAt },
                })));
            }
        }
    });
}
