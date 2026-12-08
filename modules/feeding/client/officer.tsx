import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import decoder from 'jsqr';
import type { QRCode } from 'jsqr';
import { api, ApiError, message } from '../../../client/src/api/client.ts';
import { FEEDING_API, foodSummary, formatProgramTime, handoutFoods, MAX_PACKAGE_QUANTITY, programDate, programStatus, readPublicId, unitLabel } from './contracts.ts';
import type { EventInput, FoodAmount, FoodLine, Participant, Program } from './contracts.ts';
import { FoodEntry } from './food-entry.tsx';
import type { Staff } from './auth.ts';
import { networkFailure } from './auth.ts';
import { getWorkspace, lockWorkspace, queueForOfficer, readHistory } from './storage.ts';
import type { LocalHistory, Queued, Workspace } from './storage.ts';
import { capture, preparePhone, refreshHistory, syncOfficer, validWorkspace } from './sync.ts';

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
                if (live) setError('Enter the ID printed on the card or wristband.');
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

interface HistoryRow { id: string; capturedAt: string; foods: FoodAmount[]; pending: boolean; voided: boolean }
function participantHistory(history: LocalHistory, enrollmentId: string, roundId: string): HistoryRow[] {
    const rows = new Map<string, HistoryRow>();
    for (const handover of history.handovers) {
        if (handover.enrollmentId !== enrollmentId || handover.mealId !== roundId) continue;
        const correction = history.corrections.get(handover.id);
        const foods = handoutFoods(correction?.foods ?? handover.foods, correction?.quantity ?? handover.quantity);
        rows.set(handover.id, { id: handover.id, capturedAt: handover.capturedAt, foods, pending: false,
            voided: correction?.voided ?? correction?.quantity === 0 });
    }
    for (const { event, receivedAt } of history.local) {
        if (event.kind === 'handover' && event.enrollmentId === enrollmentId && event.mealId === roundId && !rows.has(event.id))
            rows.set(event.id, { id: event.id, capturedAt: event.capturedAt,
                foods: 'foods' in event ? event.foods : handoutFoods(null, event.quantity), pending: !receivedAt, voided: false });
    }
    return [...rows.values()].sort((a,b) => b.capturedAt.localeCompare(a.capturedAt));
}

type Screen = 'entry' | 'station' | 'scan' | 'review' | 'unavailable' | 'saved' | 'status';
export function Officer({ actor, connected, onReauthenticate }: { actor: Staff; connected: boolean; onReauthenticate: () => void }): ReactNode {
    const [workspace, setWorkspace] = useState<Workspace>(), [history, setHistory] = useState<LocalHistory>();
    const [programs, setPrograms] = useState<Program[]>([]), [selected, setSelected] = useState(''), [roundId, setRoundId] = useState('');
    const [device, setDevice] = useState('Officer phone'), [screen, setScreen] = useState<Screen>('entry');
    const [busy, setBusy] = useState(false), [syncing, setSyncing] = useState(false);
    const [error, setError] = useState(''), [status, setStatus] = useState(''), [pending, setPending] = useState<Queued[]>([]);
    const [match, setMatch] = useState<Participant>(), [scan, setScan] = useState<EventInput>(), [receipt, setReceipt] = useState('');
    const [manual, setManual] = useState(''), [foods, setFoods] = useState<FoodLine[]>([]), [acknowledged, setAcknowledged] = useState(false);
    const [draftFood, setDraftFood] = useState(false);
    const [camera, setCamera] = useState(false), [preparing, setPreparing] = useState(false);
    const capturing = useRef(false), confirmedScan = useRef(''), synchronizing = useRef(false), syncAgain = useRef(false);
    const loadedSnapshot = useRef('');
    const connectedNow = useRef(connected), currentOfficer = useRef(actor.uid);
    connectedNow.current = connected;
    currentOfficer.current = actor.uid;

    async function load(): Promise<void> {
        const [saved, queued] = await Promise.all([getWorkspace(), queueForOfficer(actor.uid)]);
        if (currentOfficer.current !== actor.uid) return;
        setPending(queued);
        if (!saved || saved.scope.officerUid !== actor.uid || !await validWorkspace(saved)) {
            setWorkspace(undefined); setHistory(undefined);
            if (saved?.scope.officerUid === actor.uid) { await lockWorkspace(); setScreen('entry'); setStatus('Connect this phone to open the station.'); }
            return;
        }
        const records = await readHistory(saved);
        if (currentOfficer.current !== actor.uid) return;
        setWorkspace(saved); setHistory(records);
        if (loadedSnapshot.current !== saved.snapshotId) {
            loadedSnapshot.current = saved.snapshotId;
            setSelected(saved.program.id); setDevice(saved.deviceLabel);
        }
        const day = programDate(new Date(Date.now() + saved.clockDifference), saved.program.timezone);
        const today = records.meals.filter(row => row.serviceDate === day);
        setRoundId(previous => today.some(row => row.id === previous) ? previous : today.length === 1 ? today[0].id : '');
    }

    async function syncFailure(cause: unknown, showNetworkError: boolean): Promise<void> {
        if (cause instanceof ApiError && cause.status === 401) onReauthenticate();
        else if (cause instanceof ApiError && cause.status === 403) {
            await lockWorkspace().catch(() => {});
            setWorkspace(undefined); setHistory(undefined); setScreen('status');
            setError('This device or program assignment was denied. Ask an admin to review pending receipts on this phone.');
        } else if (showNetworkError || !networkFailure(cause)) setError(message(cause));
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
            await syncFailure(cause, manualRequest);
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
                if (live) { setPrograms(rows); setSelected(current => current || rows.find(row => programStatus(row) !== 'Finished')?.id || ''); }
            }, cause => { if (live) setError(message(cause)); });
            void synchronize();
        }
        function resume(): void { if (!document.hidden) { void load().catch(() => {}); void synchronize(); } }
        async function refresh(): Promise<void> {
            if (connectedNow.current && navigator.onLine && !synchronizing.current) {
                const saved = await getWorkspace();
                if (saved?.scope.officerUid === actor.uid && !saved.program.endedAt) {
                    try { await refreshHistory(saved); }
                    catch (cause) {
                        if ((await getWorkspace())?.snapshotId === saved.snapshotId) await syncFailure(cause, false);
                    }
                }
            }
            await load();
        }
        window.addEventListener('pageshow', resume);
        document.addEventListener('visibilitychange', resume);
        const interval = window.setInterval(() => { if (!document.hidden) void refresh().catch(() => {}); }, 30_000);
        return () => {
            live = false; window.clearInterval(interval);
            window.removeEventListener('pageshow', resume); document.removeEventListener('visibilitychange', resume);
        };
    }, [actor.uid, connected]);

    async function openStation(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!selected || busy) return;
        if (workspace?.program.id === selected && !workspace.program.endedAt && !preparing) {
            setError(''); setStatus(''); setScreen('station');
            return;
        }
        if (!connected) { setError('Connect this phone to open the station.'); return; }
        setBusy(true); setError(''); setStatus('Opening the station…');
        try {
            await preparePhone(actor, selected, device);
            await load(); setScreen('station'); setPreparing(false); setStatus('');
            void synchronize();
        } catch (cause) { setStatus(''); setError(networkFailure(cause) ? 'Connect this phone to open the station.' : message(cause)); }
        finally { setBusy(false); }
    }

    const day = workspace ? programDate(new Date(Date.now() + workspace.clockDifference), workspace.program.timezone) : '';
    const rounds = history?.meals.filter(round => round.serviceDate === day) ?? [];
    const activeRound = rounds.find(row => row.id === roundId);
    const endedAt = workspace?.program.endedAt;
    const stationScreen = (!workspace || endedAt) && screen !== 'status' && screen !== 'saved' ? 'entry' : screen;
    async function lookup(value: string): Promise<void> {
        if (!workspace || endedAt || !history || !activeRound || capturing.current) return;
        capturing.current = true; setBusy(true); setCamera(false); setError(''); setStatus('');
        const publicId = readPublicId(value), participant = history.participants.find(row => row.publicId === publicId);
        const event = { ...createEvent(activeRound.id), kind: 'scan' as const, publicId, enrollmentId: participant?.enrollmentId ?? null };
        try {
            await capture(workspace, event);
            setScan(event); setMatch(participant); setManual('');
            setFoods([]); setDraftFood(false); setAcknowledged(false); setScreen(participant ? 'review' : 'unavailable');
            await load();
            void synchronize(false, true);
        } catch (cause) { setError('Could not save on this phone. Retry in this browser. ' + message(cause)); }
        finally { capturing.current = false; setBusy(false); }
    }

    const scannedRound = history?.meals.find(row => row.id === scan?.mealId);
    const previous = match && history && scan ? participantHistory(history, match.enrollmentId, scan.mealId) : [];
    const repeat = previous.some(row => !row.voided);
    const validFoods = foods.length > 0 && foods.every(food => Number.isInteger(food.quantity) && food.quantity >= 1 && food.quantity <= MAX_PACKAGE_QUANTITY);
    const recordLabel = !foods.length ? 'Record handout' : foods.length === 1 ? 'Record ' + foodSummary(foods) : `Record handout (${foods.length} food types)`;
    async function confirm(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!workspace || endedAt || !match || !scan || scan.mealId !== activeRound?.id || !validFoods || draftFood || capturing.current
            || confirmedScan.current === scan.id || repeat && !acknowledged) return;
        capturing.current = true; setBusy(true); setError(''); setStatus('');
        const handover: EventInput = { ...createEvent(scan.mealId), kind: 'handover', parentId: scan.id, enrollmentId: match.enrollmentId,
            foods, repeatAcknowledged: repeat && acknowledged };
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
        if (!workspace || endedAt || !activeRound) return;
        setScreen('scan'); setCamera(true); setMatch(undefined); setScan(undefined); setManual(''); setError(''); setStatus('');
    }
    function cancel(): void {
        setScreen(workspace && !endedAt ? 'station' : 'entry'); setCamera(false); setMatch(undefined); setScan(undefined); setError('');
    }
    const shownPrograms = programs.length ? programs : workspace ? [workspace.program] : [];
    const selectedProgram = shownPrograms.find(program => program.id === selected);
    const stationProgram = workspace?.program ?? selectedProgram;
    const selectedFinished = (workspace?.program.id === selected && !!endedAt) || (selectedProgram && programStatus(selectedProgram) === 'Finished');
    const receiptQueued = pending.find(row => row.id === receipt);
    const receiptSent = history?.local.some(row => row.event.id === receipt && row.receivedAt);
    const waiting = pending.filter(row => !row.held).length;
    return <main className="officer-layout section-stack">
        <div className="station-header">
            <div><h1>{stationProgram?.name ?? 'Officer station'}</h1>
                {activeRound && stationScreen !== 'entry' && <p>{activeRound.name} · {activeRound.serviceDate}</p>}
            </div>
            {!connected && <span className="pill offline">Offline</span>}
        </div>
        {error && <p className="notice error" role="alert">{error}</p>}
        {status && <p className="notice" role="status">{status}</p>}
        {workspace && endedAt && <p className="notice" role="status">Program ended {formatProgramTime(endedAt, workspace.program.timezone)}. You can still sync earlier receipts.</p>}
        {!workspace && !connected && <p className="notice">Connect this phone to open the station.</p>}
        {(stationScreen === 'entry' || preparing) && (connected || workspace) && <form className="panel section-stack" onSubmit={openStation}>
            {preparing && <h2>Phone setup</h2>}
            {connected && (!workspace || preparing) && <label>Assigned program<select value={selected} onChange={event => setSelected(event.target.value)} required>
                <option value="">Choose a program</option>{shownPrograms.map(program => <option key={program.id} value={program.id}>{program.name}</option>)}
            </select></label>}
            {preparing && <label>Device label<input value={device} onChange={event => setDevice(event.target.value)} required maxLength={100}/></label>}
            {!shownPrograms.length && <p className="muted">Ask an admin to assign your account to a program.</p>}
            <button className="primary-action" disabled={busy || !selected || selectedFinished}>Scanning station mode</button>
            {preparing && <button type="button" className="secondary" onClick={() => { setPreparing(false); if (workspace) setSelected(workspace.program.id); }}>Cancel</button>}
        </form>}
        {workspace && stationScreen === 'station' && !preparing && <section className="panel section-stack scanner-panel" aria-label="Scanning station">
            {!activeRound && rounds.length > 0 && <label>Distribution round<select value={roundId} onChange={event => setRoundId(event.target.value)}>
                <option value="">Choose a round</option>{rounds.map(round => <option value={round.id} key={round.id}>{round.name}</option>)}
            </select></label>}
            {!rounds.length && <p className="notice">Ask an admin to schedule a round for {day}.</p>}
            <button className="primary-action" disabled={!activeRound || busy} onClick={newScan}>Scan card or wristband</button>
            {activeRound && rounds.length > 1 && <button className="secondary" onClick={() => setRoundId('')}>Change round</button>}
        </section>}
        {workspace && stationScreen === 'scan' && <section className="panel section-stack scanner-panel">
            <h2>Scan card or wristband</h2>
            {activeRound && (camera ? <Camera onRead={value => void lookup(value)}/> : <button className="secondary" disabled={busy} onClick={() => setCamera(true)}>Open camera</button>)}
            <form className="section-stack" onSubmit={event => { event.preventDefault(); void lookup(manual); }}>
                <label>Printed ID<input value={manual} disabled={!activeRound} onChange={event => setManual(event.target.value)} placeholder="FP-0142" autoCapitalize="characters" autoComplete="off" required/></label>
                <div className="button-row"><button disabled={busy || !activeRound}>Find participant</button><button type="button" className="secondary" disabled={busy} onClick={cancel}>Back to station</button></div>
            </form>
        </section>}
        {workspace && stationScreen === 'unavailable' && <section className="panel section-stack">
            <h2>History unavailable on this phone</h2><p>Check the printed ID or direct the participant to registration.</p>
            <div className="button-row"><button onClick={newScan}>Scan again</button><button className="secondary" onClick={cancel}>Done</button></div>
        </section>}
        {workspace && match && stationScreen === 'review' && <section className="panel section-stack">
            <div><span className="muted">{match.publicId}</span><h2>{match.name}</h2></div>
            <div><h3>Earlier handouts this round</h3>{previous.length ? <ul className="plain-list">
                {previous.map(row => <li key={row.id}>
                    <strong>{row.foods.map(food => `${food.name} · ${food.quantity} ${unitLabel(food.unit, food.quantity)}`).join(', ') || 'Voided handout'}</strong>
                    <small>{formatProgramTime(row.capturedAt, workspace.program.timezone)} · {row.voided ? 'Voided' : row.pending ? 'Saved on this phone' : 'Sent'}</small>
                </li>)}
            </ul> : <p>No handouts in this phone’s history for {scannedRound?.name ?? 'this round'}.</p>}</div>
            <form className="section-stack" onSubmit={confirm}>
                <FoodEntry foods={foods} suggestions={history?.foods ?? []} onChange={setFoods} onDraftChange={setDraftFood} disabled={busy}/>
                {repeat && <label className="notice warning check-row"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)}/>
                    <span>Confirm this is an additional serving.</span></label>}
                {!foods.length && <p className="muted">Add at least one food to continue.</p>}
                {foods.length > 0 && draftFood && <p className="muted">Add the typed food or clear the field before recording.</p>}
                {scannedRound?.id !== activeRound?.id && <p className="notice">The round changed. Return to the station and scan again.</p>}
                <button className="primary-action" disabled={busy || !validFoods || draftFood || scannedRound?.id !== activeRound?.id || repeat && !acknowledged}>{recordLabel}</button>
                <button className="secondary" type="button" disabled={busy} onClick={cancel}>Cancel handout</button>
            </form>
        </section>}
        {screen === 'saved' && <section className="panel section-stack">
            <h2>Recorded for {match?.name} — {foodSummary(foods)}.</h2>
            {receiptQueued?.held ? <div className="notice warning" role="status">This receipt needs admin review. <button type="button" className="secondary" onClick={() => setScreen('status')}>View receipt</button></div>
                : <p className="notice" role="status">{receiptSent ? 'Sent' : 'Saved on this phone. You can scan the next participant.'}</p>}
            <div className="receipt"><strong>Receipt ID</strong><code>{receipt}</code></div>
            <button className="primary-action" onClick={newScan} disabled={!workspace || !!endedAt || !activeRound}>Scan next participant</button>
            <button className="secondary" onClick={cancel}>Back to station</button>
        </section>}
        <section className="panel section-stack">
            <div className="section-heading"><h2>Receipts</h2><span className="pill">{waiting} {waiting === 1 ? 'receipt' : 'receipts'} waiting to send</span></div>
            {pending.length > waiting && <p className="warning">{pending.length - waiting} {pending.length - waiting === 1 ? 'receipt needs' : 'receipts need'} admin review.</p>}
            {workspace && (!connected || screen === 'status') && <p className="muted">History on this phone · Last updated {workspace.lastSync ? formatProgramTime(workspace.lastSync, workspace.program.timezone) : 'unavailable'}</p>}
            <div className="button-row"><button className="secondary" disabled={syncing} onClick={() => void synchronize(true)}>{syncing ? 'Syncing…' : 'Sync now'}</button>
                {screen !== 'status' && <button className="secondary" disabled={busy} onClick={() => { setCamera(false); setScreen('status'); }}>View receipts</button>}
                {connected && !preparing && (stationScreen === 'entry' || stationScreen === 'station') && <button className="secondary" disabled={busy} onClick={() => setPreparing(true)}>Open phone setup</button>}
                {screen === 'status' && <button className="secondary" onClick={cancel}>Back to station</button>}</div>
            {screen === 'status' && <ul className="plain-list">
                {pending.map(row => <li key={row.id}><code>{row.id}</code><small>{row.kind === 'scan' ? 'Scan' : 'Handout'} · {row.held ? 'This receipt needs admin review.' : 'Saved on this phone'}{row.reason && ' · ' + row.reason}</small></li>)}
                {history?.local.filter(row => row.receivedAt).map(row => <li key={row.event.id}><code>{row.event.id}</code><small>Sent</small></li>)}
                {!pending.length && !history?.local.length && <li>No receipts saved on this phone.</li>}
            </ul>}
        </section>
    </main>;
}
