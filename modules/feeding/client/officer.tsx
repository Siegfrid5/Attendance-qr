import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import decoder from 'jsqr';
import type { QRCode } from 'jsqr';
import { api, ApiError, message } from '../../../client/src/api/client.ts';
import { FEEDING_API, formatProgramTime, MAX_PACKAGE_QUANTITY, programDate, readPublicId } from './contracts.ts';
import type { EventInput, Participant, Program } from './contracts.ts';
import type { Staff } from './auth.ts';
import { networkFailure } from './auth.ts';
import { getWorkspace, lockWorkspace, queueForOfficer, readHistory } from './storage.ts';
import type { LocalHistory, Queued, Workspace } from './storage.ts';
import { capture, preparePhone, syncOfficer, validWorkspace } from './sync.ts';

// jsQR's package entry is a callable CommonJS export with TypeScript ESM declarations.
const jsQR = decoder as unknown as (pixels: Uint8ClampedArray, width: number, height: number, options: { inversionAttempts: 'attemptBoth' }) => QRCode | null;

function Camera({ onRead }: { onRead: (value: string) => void }): ReactNode {
    const video = useRef<HTMLVideoElement>(null), callback = useRef(onRead);
    const [error, setError] = useState('');
    callback.current = onRead;
    useEffect(() => {
        let live = true, stream: MediaStream | undefined, frame = 0;
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d', { willReadFrequently: true });
        function stop(): void {
            live = false;
            cancelAnimationFrame(frame);
            stream?.getTracks().forEach(track => track.stop());
        }
        function hidden(): void { if (document.hidden) stop(); }
        document.addEventListener('visibilitychange', hidden);
        async function start(): Promise<void> {
            try {
                if (!context || !video.current || !navigator.mediaDevices?.getUserMedia) throw new Error('Camera unavailable');
                stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
                if (!live || !video.current) { stop(); return; }
                const screen = video.current;
                screen.srcObject = stream;
                await screen.play();
                let last = 0;
                function decode(now: number): void {
                    if (!live) return;
                    if (now - last >= 130 && screen.videoWidth && context) {
                        last = now;
                        canvas.width = Math.min(screen.videoWidth, 640);
                        canvas.height = Math.round(screen.videoHeight * canvas.width / screen.videoWidth);
                        context.drawImage(screen, 0, 0, canvas.width, canvas.height);
                        const image = context.getImageData(0,0,canvas.width,canvas.height);
                        const code = jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' });
                        if (code) { stop(); callback.current(code.data); return; }
                    }
                    frame = requestAnimationFrame(decode);
                }
                frame = requestAnimationFrame(decode);
            } catch {
                if (live) setError('Camera unavailable. Enter the printed ID below.');
                stop();
            }
        }
        void start();
        return () => { stop(); document.removeEventListener('visibilitychange', hidden); };
    }, []);
    return error ? <p className="notice">{error}</p> : <video ref={video} playsInline muted aria-label="QR camera preview"/>;
}

function createEvent(mealId: string): Pick<EventInput, 'id' | 'mealId' | 'capturedAt' | 'offsetMinutes'> {
    const date = new Date();
    return { id: crypto.randomUUID(), mealId, capturedAt: date.toISOString(), offsetMinutes: -date.getTimezoneOffset() };
}

interface HistoryRow { id: string; mealId: string; capturedAt: string; quantity: number; pending: boolean; voided: boolean }
function participantHistory(history: LocalHistory, enrollmentId: string): HistoryRow[] {
    const rows = new Map<string, HistoryRow>();
    for (const handover of history.handovers) {
        if (handover.enrollmentId !== enrollmentId) continue;
        const quantity = history.corrections.get(handover.id) ?? handover.quantity ?? 0;
        rows.set(handover.id, { id: handover.id, mealId: handover.mealId, capturedAt: handover.capturedAt, quantity, pending: false, voided: quantity === 0 });
    }
    for (const { event, receivedAt } of history.local) {
        if (event.kind === 'handover' && event.enrollmentId === enrollmentId && !rows.has(event.id))
            rows.set(event.id, { id: event.id, mealId: event.mealId, capturedAt: event.capturedAt, quantity: event.quantity, pending: !receivedAt, voided: false });
    }
    return [...rows.values()].sort((a,b) => b.capturedAt.localeCompare(a.capturedAt));
}

type Screen = 'home' | 'scan' | 'review' | 'unavailable' | 'saved' | 'status';
export function Officer({ actor, connected, onReauthenticate }: { actor: Staff; connected: boolean; onReauthenticate: () => void }): ReactNode {
    const [workspace, setWorkspace] = useState<Workspace>(), [history, setHistory] = useState<LocalHistory>();
    const [programs, setPrograms] = useState<Program[]>([]), [selected, setSelected] = useState(''), [mealId, setMealId] = useState('');
    const [device, setDevice] = useState('Officer phone'), [screen, setScreen] = useState<Screen>('home');
    const [busy, setBusy] = useState(false), [syncing, setSyncing] = useState(false);
    const [error, setError] = useState(''), [status, setStatus] = useState(''), [pending, setPending] = useState<Queued[]>([]);
    const [match, setMatch] = useState<Participant>(), [scan, setScan] = useState<EventInput>(), [receipt, setReceipt] = useState('');
    const [manual, setManual] = useState(''), [packages, setPackages] = useState('1'), [acknowledged, setAcknowledged] = useState(false);
    const [camera, setCamera] = useState(false), [preparing, setPreparing] = useState(false);
    const capturing = useRef(false), confirmedScan = useRef(''), synchronizing = useRef(false), syncAgain = useRef(false);
    const connectedNow = useRef(connected), currentOfficer = useRef(actor.uid);
    connectedNow.current = connected;
    currentOfficer.current = actor.uid;

    async function load(): Promise<void> {
        const [saved, queued] = await Promise.all([getWorkspace(), queueForOfficer(actor.uid)]);
        if (currentOfficer.current !== actor.uid) return;
        setPending(queued);
        if (!saved || saved.scope.officerUid !== actor.uid || !await validWorkspace(saved)) {
            setWorkspace(undefined); setHistory(undefined);
            if (saved?.scope.officerUid === actor.uid) { await lockWorkspace(); setScreen('home'); setStatus('Offline access expired. Connect to prepare again.'); }
            return;
        }
        const records = await readHistory(saved);
        if (currentOfficer.current !== actor.uid) return;
        setWorkspace(saved); setHistory(records); setSelected(saved.program.id); setDevice(saved.deviceLabel);
        const day = programDate(new Date(Date.now() + saved.clockDifference), saved.program.timezone);
        setMealId(previous => records.meals.some(row => row.id === previous) ? previous : records.meals.find(row => row.serviceDate === day)?.id ?? '');
    }

    async function synchronize(manualRequest = false, newEvent = false): Promise<void> {
        if (synchronizing.current) { syncAgain.current ||= newEvent; return; }
        if (!connectedNow.current || !navigator.onLine) {
            if (manualRequest && navigator.onLine) onReauthenticate();
            else if (manualRequest) setStatus('Connect to send pending receipts.');
            return;
        }
        synchronizing.current = true; setSyncing(true);
        if (manualRequest) { setError(''); setStatus(''); }
        try {
            await syncOfficer(actor.uid);
            await load();
            if (manualRequest) setStatus('Sync finished. Check pending receipts below.');
        } catch (cause) {
            if (cause instanceof ApiError && cause.status === 401) onReauthenticate();
            else if (cause instanceof ApiError && cause.status === 403) {
                await lockWorkspace().catch(() => {});
                setWorkspace(undefined); setHistory(undefined); setScreen('status');
                setError('This device or program assignment was denied. Ask an admin to review pending receipts on this phone.');
            } else if (manualRequest || !networkFailure(cause)) setError(message(cause));
        } finally {
            synchronizing.current = false; setSyncing(false);
            if (syncAgain.current) { syncAgain.current = false; void synchronize(); }
        }
    }

    useEffect(() => {
        let live = true;
        void load().catch(() => { if (live) setError('Local data is unavailable. Use the same browser and prepare this phone again.'); });
        if (connected) {
            void api<Program[]>(FEEDING_API + '/programs').then(rows => {
                if (live) { setPrograms(rows); setSelected(current => current || rows[0]?.id || ''); }
            }, cause => { if (live) setError(message(cause)); });
            void synchronize();
        }
        function resume(): void { if (!document.hidden) { void load().catch(() => {}); void synchronize(); } }
        window.addEventListener('pageshow', resume);
        document.addEventListener('visibilitychange', resume);
        const interval = window.setInterval(() => { if (!document.hidden) void load().catch(() => {}); }, 30_000);
        return () => {
            live = false; window.clearInterval(interval);
            window.removeEventListener('pageshow', resume); document.removeEventListener('visibilitychange', resume);
        };
    }, [actor.uid, connected]);

    async function prepare(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!selected || !connected || busy) return;
        setBusy(true); setError(''); setStatus('Downloading roster, history, and scanner…');
        try {
            await preparePhone(actor, selected, device);
            await load(); setScreen('home'); setPreparing(false); setStatus('');
            void synchronize();
        } catch (cause) { setStatus(''); setError(message(cause)); }
        finally { setBusy(false); }
    }

    async function lookup(value: string): Promise<void> {
        if (!workspace || !history || !mealId || capturing.current) return;
        capturing.current = true; setBusy(true); setCamera(false); setError(''); setStatus('');
        const publicId = readPublicId(value), participant = history.participants.find(row => row.publicId === publicId);
        const event = { ...createEvent(mealId), kind: 'scan' as const, publicId, enrollmentId: participant?.enrollmentId ?? null };
        try {
            await capture(workspace, event);
            setScan(event); setMatch(participant); setManual('');
            setPackages('1'); setAcknowledged(false); setScreen(participant ? 'review' : 'unavailable');
            await load();
            void synchronize(false, true);
        } catch (cause) { setError('Could not save on this phone. Retry in this browser. ' + message(cause)); }
        finally { capturing.current = false; setBusy(false); }
    }

    const meals = history?.meals ?? [], activeMeal = meals.find(row => row.id === mealId);
    const previous = match && history ? participantHistory(history, match.enrollmentId) : [];
    const repeat = previous.some(row => row.mealId === mealId && !row.voided);
    async function confirm(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!workspace || !match || !scan || capturing.current || confirmedScan.current === scan.id || repeat && !acknowledged) return;
        const number = Number(packages);
        if (!Number.isInteger(number) || number < 1 || number > MAX_PACKAGE_QUANTITY) { setError('Enter an actual quantity between 1 and 1000.'); return; }
        capturing.current = true; setBusy(true); setError(''); setStatus('');
        const handover: EventInput = { ...createEvent(scan.mealId), kind: 'handover', parentId: scan.id, enrollmentId: match.enrollmentId,
            quantity: number, repeatAcknowledged: repeat && acknowledged };
        try {
            await capture(workspace, handover);
            confirmedScan.current = scan.id;
            setReceipt(handover.id); setScreen('saved');
            await load();
            void synchronize(false, true);
        } catch (cause) { setError('Could not save on this phone. Retry here or use the station’s fallback record. ' + message(cause)); }
        finally { capturing.current = false; setBusy(false); }
    }
    function newScan(): void {
        setScreen('scan'); setCamera(true); setMatch(undefined); setScan(undefined); setManual(''); setError(''); setStatus('');
    }
    function cancel(): void {
        setScreen('home'); setCamera(false); setMatch(undefined); setScan(undefined); setError('');
    }
    const shownPrograms = programs.length ? programs : workspace ? [workspace.program] : [];
    return <main className="officer-layout section-stack">
        <div className="station-header">
            <div><h1>{workspace?.program.name ?? 'Officer station'}</h1><p>{workspace?.deviceLabel ?? 'Prepare this phone before distribution.'}</p></div>
            <span className={connected ? 'pill' : 'pill offline'}>{connected ? 'Online' : 'Offline'}</span>
        </div>
        {error && <p className="notice error" role="alert">{error}</p>}
        {status && <p className="notice" role="status">{status}</p>}
        {!workspace && !connected && <p className="notice">Offline preparation unavailable. Connect and sign in on the phone you will use.</p>}
        {connected && (!workspace || preparing) && <form className="panel section-stack" onSubmit={prepare}>
            <h2>Prepare this phone</h2>
            <label>Assigned program<select value={selected} onChange={event => setSelected(event.target.value)} required>
                <option value="">Choose a program</option>{shownPrograms.map(program => <option key={program.id} value={program.id}>{program.name}</option>)}
            </select></label>
            <label>Device label<input value={device} onChange={event => setDevice(event.target.value)} required maxLength={100}/></label>
            {!shownPrograms.length && <p className="muted">Ask an admin to assign your account to a program.</p>}
            <button disabled={busy || !selected}>Prepare offline</button>
        </form>}
        {workspace && screen === 'home' && <section className="panel section-stack scanner-panel">
            <div className="station-status"><span className="pill ready">Ready offline</span><small>Through {formatProgramTime(new Date(workspace.scope.expiresAt).toISOString(), workspace.program.timezone)}</small></div>
            <label>Service meal<select value={mealId} onChange={event => setMealId(event.target.value)}>
                <option value="">Choose a meal</option>{meals.map(meal => <option value={meal.id} key={meal.id}>{meal.serviceDate} · {meal.name}</option>)}
            </select></label>
            <button className="primary-action" disabled={!activeMeal || busy} onClick={newScan}>New QR scan</button>
            {connected && <button className="secondary" onClick={() => setPreparing(value => !value)}>Refresh preparation</button>}
        </section>}
        {workspace && screen === 'scan' && <section className="panel section-stack scanner-panel">
            <h2>Scan participant QR</h2>
            {camera ? <Camera onRead={value => void lookup(value)}/> : <button className="secondary" disabled={busy} onClick={() => setCamera(true)}>Open camera</button>}
            <form className="section-stack" onSubmit={event => { event.preventDefault(); void lookup(manual); }}>
                <label>Printed ID<input value={manual} onChange={event => setManual(event.target.value)} placeholder="FP-0142" autoCapitalize="characters" autoComplete="off" required/></label>
                <div className="button-row"><button disabled={busy}>Look up ID</button><button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancel</button></div>
            </form>
        </section>}
        {workspace && screen === 'unavailable' && <section className="panel section-stack">
            <h2>History unavailable on this phone</h2><p>Check the printed ID or direct the participant to registration.</p>
            <div className="button-row"><button onClick={newScan}>Scan again</button><button className="secondary" onClick={cancel}>Done</button></div>
        </section>}
        {workspace && match && screen === 'review' && <section className="panel section-stack">
            <div><span className="muted">{match.publicId}</span><h2>{match.name}</h2></div>
            <div><h3>Meal history</h3>{previous.length ? <ul className="plain-list">
                {previous.map(row => <li key={row.id}>
                    <strong>{meals.find(meal => meal.id === row.mealId)?.name ?? 'Meal'} · {row.voided ? 'Voided' : row.quantity + ' package' + (row.quantity === 1 ? '' : 's')}</strong>
                    <small>{formatProgramTime(row.capturedAt, workspace.program.timezone)} · {row.pending ? 'Pending sync' : 'Synced'}</small>
                </li>)}
            </ul> : <p>No confirmed handovers in this phone’s history.</p>}</div>
            <form className="section-stack" onSubmit={confirm}>
                {repeat && <label className="notice warning check-row"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)}/>
                    <span>This meal already has a handover. I am confirming another actual serving.</span></label>}
                <label>Packages given<input type="number" value={packages} min={1} max={1000} onChange={event => setPackages(event.target.value)} required/></label>
                <button className="primary-action" disabled={busy || repeat && !acknowledged}>Confirm food given</button>
                <button className="secondary" type="button" disabled={busy} onClick={cancel}>Cancel handover</button>
            </form>
        </section>}
        {screen === 'saved' && <section className="panel section-stack">
            <h2>Saved on this phone</h2><p>{match?.name} · {packages} {packages === '1' ? 'package' : 'packages'}</p>
            <div className="receipt"><strong>Receipt ID</strong><code>{receipt}</code></div>
            <button className="primary-action" onClick={newScan} disabled={!workspace}>New QR scan</button>
            <button className="secondary" onClick={cancel}>Done</button>
        </section>}
        <section className="panel section-stack">
            <div className="section-heading"><h2>Sync status</h2><span className="pill">{pending.length} pending</span></div>
            <p className="muted">Last successful sync {workspace?.lastSync ? formatProgramTime(workspace.lastSync, workspace.program.timezone) : 'unavailable'}</p>
            <div className="button-row"><button className="secondary" disabled={syncing} onClick={() => void synchronize(true)}>{syncing ? 'Syncing…' : 'Sync now'}</button>
                {screen !== 'status' && <button className="secondary" disabled={busy} onClick={() => { setCamera(false); setScreen('status'); }}>View receipts</button>}
                {screen === 'status' && <button className="secondary" onClick={cancel}>Back to station</button>}</div>
            {screen === 'status' && <ul className="plain-list">
                {pending.map(row => <li key={row.id}><code>{row.id}</code><small>{row.kind === 'scan' ? 'Scan' : 'Handover'} · {row.held ? 'Needs review' : 'Pending sync'}{row.reason && ' · ' + row.reason}</small></li>)}
                {history?.local.filter(row => row.receivedAt).map(row => <li key={row.event.id}><code>{row.event.id}</code><small>Synced</small></li>)}
                {!pending.length && !history?.local.length && <li>No receipts saved on this phone.</li>}
            </ul>}
        </section>
    </main>;
}
