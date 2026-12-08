import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, message } from '../../../client/src/api/client.ts';
import { EVENT_BATCH_SIZE, FEEDING_API, foodSummary, formatProgramTime, handoutFoods } from './contracts.ts';
import type { DeviceStatus, Program, RecoveryPreview, UploadOutcome } from './contracts.ts';
import { byCaptureOrder, queueForRecovery, recordAcknowledgments } from './storage.ts';
import type { Queued } from './storage.ts';
import { sealBody } from './sync.ts';
import { field, Notices, ProgramBadge, programApi, useTask } from './admin-common.tsx';
import { Assignment, CreateProgram, FoodSuggestions, ProgramManagement, ProgramOverview, Schedule } from './admin-setup.tsx';
import type { ProgramSection } from './admin-setup.tsx';
import { ProgramDetail } from './admin-report.tsx';
import { Participants } from './participants.tsx';
import { Accounts } from './staff-accounts.tsx';

function Devices({ program }: { program: Program }): ReactNode {
    const path = programApi(program), task = useTask();
    const [devices, setDevices] = useState<DeviceStatus[]>([]), [local, setLocal] = useState<Queued[]>([]);
    const [preview, setPreview] = useState<{ rows: Queued[]; data: RecoveryPreview } | null>(null);
    async function load(): Promise<void> {
        const [status, queued] = await Promise.all([api<DeviceStatus[]>(path + '/devices'), queueForRecovery(program.id).catch(() => [])]);
        setDevices(status); setLocal(queued.sort(byCaptureOrder));
    }
    useEffect(() => { void load().catch(error => task.setError(message(error))); }, [path]);
    function revoke(device: DeviceStatus): void {
        if (!window.confirm('Revoke ' + device.label + '? Unsynced work will need admin review.')) return;
        void task.run(async () => { await api(path + '/devices/' + device.deviceId, 'DELETE', {}); await load(); }, 'Device revoked.');
    }
    function startRecovery(): void {
        const rows = local.slice(0, EVENT_BATCH_SIZE);
        void task.run(async () => setPreview({ rows, data: await api<RecoveryPreview>(path + '/recovery/preview', 'POST', rows.map(sealBody)) }));
    }
    function recover(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        if (!preview) return;
        const reason = field(new FormData(event.currentTarget), 'reason');
        void task.run(async () => {
            const outcomes = await api<UploadOutcome[]>(path + '/recovery/apply', 'POST',
                { items: preview.rows.map(sealBody), confirmation: preview.data.confirmation, reason });
            await recordAcknowledgments(preview.rows, outcomes);
            await load(); setPreview(null);
            const held = outcomes.find(row => 'reason' in row);
            if (held && 'reason' in held) throw new Error(held.reason);
        }, 'Recovered receipts are in the distribution log.');
    }
    return <section className="section-stack">
        <h2>Devices</h2>
        <Notices {...task}/>
        <section className="panel section-stack">
            <h3>Program devices and trusted admin browsers</h3>
            <button className="secondary" onClick={() => void task.run(load)} disabled={task.busy}>Refresh device status</button>
            {devices.length ? <div className="table-wrap"><table>
                <thead><tr><th>Device</th><th>Staff member</th><th>Last contact</th><th>Last reported pending</th><th>Access</th></tr></thead>
                <tbody>{devices.map(row => <tr key={row.deviceId + row.staff}><td>{row.label}</td><td>{row.staff}</td>
                    <td>{formatProgramTime(row.lastContact, program.timezone)}</td><td>{row.pending ?? 'Unreported'}{row.reportedAt && <small>{formatProgramTime(row.reportedAt, program.timezone)}</small>}</td>
                    <td>{row.revoked ? 'Revoked' : <button className="secondary compact" onClick={() => revoke(row)} disabled={task.busy}>Revoke device</button>}</td></tr>)}</tbody>
            </table></div> : <p>No officer has prepared a device for this program.</p>}
        </section>
        <section className="panel section-stack">
            <h3>Recover receipts from this device</h3>
            <p>{local.length} sealed {local.length === 1 ? 'receipt' : 'receipts'} in this browser for the selected program.</p>
            <button disabled={!local.length || task.busy} onClick={startRecovery}>Preview recovery</button>
            {preview && <form className="section-stack" onSubmit={recover}>
                <ul className="plain-list">{preview.data.events.map(row => <li key={row.id}>{row.kind} · {row.participant ?? 'Unresolved lookup'} · {row.officer}
                    <small>{formatProgramTime(row.capturedAt, program.timezone)} · {row.id}</small>
                    {row.kind === 'handover' && <small>{foodSummary(handoutFoods(row.foods, row.quantity))}</small>}</li>)}</ul>
                <label>Recovery reason<input name="reason" required maxLength={100}/></label>
                <div className="button-row"><button disabled={task.busy}>Apply recovery</button><button className="secondary" type="button" onClick={() => setPreview(null)}>Cancel</button></div>
            </form>}
        </section>
    </section>;
}

type Page = ProgramSection | 'programs' | 'create' | 'accounts' | 'create-officer';

export function Admin(): ReactNode {
    const [programs, setPrograms] = useState<Program[] | null>(null), [selected, setSelected] = useState('');
    const [page, setPage] = useState<Page>('programs'), [error, setError] = useState('');
    const [preferredOfficer, setPreferredOfficer] = useState('');
    const current = programs?.find(program => program.id === selected);
    useEffect(() => {
        if (page !== 'programs') return;
        const request = new AbortController();
        setError('');
        void api<Program[]>(FEEDING_API + '/programs', 'GET', undefined, undefined, request.signal).then(rows => {
            if (!request.signal.aborted) setPrograms(rows);
        }, cause => { if (!request.signal.aborted) setError(message(cause)); });
        return () => request.abort();
    }, [page]);

    function open(program: Program): void {
        setSelected(program.id); setPreferredOfficer(''); setPage('overview');
    }
    function created(program: Program): void {
        setPrograms(rows => [program, ...(rows ?? [])]);
        open(program);
    }
    function ended(program: Program): void {
        setPrograms(rows => rows?.map(row => row.id === program.id ? program : row) ?? null);
    }
    function officerCreated(username: string): void {
        setPreferredOfficer(username); setPage('assignment');
    }

    function renderPage(): ReactNode {
        if (page === 'create') return <CreateProgram onCreate={created}/>;
        if (page === 'accounts') return <Accounts/>;
        if (page === 'programs' || !current) return <section className="section-stack">
            <div className="section-heading"><h1>Program dashboard</h1><button onClick={() => setPage('create')}>New program</button></div>
            {error && <p className="notice error" role="alert">{error}</p>}
            {programs?.length ? <ul className="program-list">{programs.map(row => <li key={row.id}>
                <button className="program-entry" onClick={() => open(row)}>
                    <span><strong>{row.name}</strong><small>{row.startsOn} to {row.endsOn} · {row.timezone}</small></span>
                    <ProgramBadge program={row}/>
                </button>
            </li>)}</ul> : programs ? <p className="panel">No programs yet.</p> : !error && <p className="panel" role="status">Loading programs…</p>}
        </section>;
        switch (page) {
            case 'overview': return <ProgramOverview key={current.id} program={current} onOpen={setPage}/>;
            case 'schedule': return <Schedule key={current.id} program={current}/>;
            case 'assignment': return <Assignment key={current.id} program={current} preferredOfficer={preferredOfficer} onCreateOfficer={() => setPage('create-officer')}/>;
            case 'create-officer': return <Accounts onOfficerCreated={officerCreated}/>;
            case 'participants':
            case 'labels': return <Participants key={current.id} program={current} labelsOnly={page === 'labels'}/>;
            case 'foods': return <FoodSuggestions key={current.id} program={current}/>;
            case 'report': return <ProgramDetail key={current.id} program={current}/>;
            case 'management': return <ProgramManagement key={current.id} program={current} onEnd={ended} onReport={() => setPage('report')}/>;
            case 'devices': return <Devices key={current.id} program={current}/>;
        }
    }

    const insideProgram = !!current && page !== 'programs' && page !== 'accounts' && page !== 'create';
    return <div className="admin-layout">
        <aside className="sidebar">
            <nav aria-label="Admin navigation">
                <button className={page !== 'accounts' ? 'selected' : ''} aria-current={page === 'programs' ? 'page' : undefined} onClick={() => setPage('programs')}>Program dashboard</button>
                <button className={page === 'accounts' ? 'selected' : ''} aria-current={page === 'accounts' ? 'page' : undefined} onClick={() => setPage('accounts')}>Staff accounts</button>
            </nav>
        </aside>
        <main className="admin-content section-stack">
            {page === 'create' && <button className="secondary" onClick={() => setPage('programs')}>Back to programs</button>}
            {insideProgram && <div className="program-context button-row">
                {page === 'overview' ? <button className="secondary" onClick={() => setPage('programs')}>Back to programs</button>
                    : page === 'create-officer' ? <button className="secondary" onClick={() => setPage('assignment')}>Back to assignment</button>
                    : <button className="secondary" onClick={() => setPage('overview')}>Back to program</button>}
                {page !== 'overview' && page !== 'report' && <strong>{current.name}</strong>}
            </div>}
            {renderPage()}
        </main>
    </div>;
}
