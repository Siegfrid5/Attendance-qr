import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, apiPdf, message } from '../../../client/src/api/client.ts';
import { EVENT_BATCH_SIZE, FEEDING_API, formatProgramTime } from './contracts.ts';
import type { DeviceStatus, Label, LedgerPage, LogRow, Meal, Participant, Program, RecoveryPreview, UploadOutcome } from './contracts.ts';
import { sampleStock } from './print-stock.ts';
import type { PrintKind, PrintStock } from './print-stock.ts';
import { byCaptureOrder, queueForRecovery, recordAcknowledgments } from './storage.ts';
import type { Queued } from './storage.ts';
import { sealBody } from './sync.ts';

const programApi = (program: Program): string => FEEDING_API + '/programs/' + program.id;
type AccountsList = { admins: string[]; officers: string[] };
type OfficerAssignment = { username: string; active: boolean };

function useTask() {
    const [busy, setBusy] = useState(false), [feedback, setFeedback] = useState(''), [error, setError] = useState('');
    const locked = useRef(false);
    async function run(operation: () => Promise<void>, success = ''): Promise<void> {
        if (locked.current) return;
        locked.current = true;
        setBusy(true); setFeedback(''); setError('');
        try { await operation(); setFeedback(success); }
        catch (cause) { setError(message(cause)); }
        finally { locked.current = false; setBusy(false); }
    }
    return { busy, run, error, feedback, setError };
}
function Notices({ error, feedback }: {error: string; feedback: string}): ReactNode {
    return <>{error && <p className="notice error" role="alert">{error}</p>}{feedback && <p className="notice" role="status">{feedback}</p>}</>;
}
const field = (form: FormData, key: string): string => String(form.get(key) ?? '').trim();

function Accounts(): ReactNode {
    const task = useTask();
    const [accounts, setAccounts] = useState<AccountsList | null>(null);
    const load = (): Promise<AccountsList> => api<AccountsList>('/api/accounts');
    useEffect(() => { let live = true; void load().then(data => { if (live) setAccounts(data); }, error => { if (live) task.setError(message(error)); }); return () => { live = false; }; }, []);
    function submit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const form = event.currentTarget, values = new FormData(form);
        void task.run(async () => {
            try {
                await api('/api/accounts', 'POST', { username: field(values, 'username'), role: field(values, 'role'), password: String(values.get('password') ?? ''), status: 'active', subset: null });
                setAccounts(await load());
                form.reset();
            } finally {
                const password = form.elements.namedItem('password');
                if (password instanceof HTMLInputElement) password.value = '';
            }
        }, 'Staff account created.');
    }
    return <section className="section-stack">
        <h2>Staff accounts</h2>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={submit}>
            <h3>Create staff account</h3>
            <div className="field-grid">
                <label>Username<input name="username" required autoComplete="off"/></label>
                <label>Role<select name="role"><option value="member">Officer</option><option value="admin">Admin</option></select></label>
                <label>Initial password<input type="password" name="password" required minLength={12} autoComplete="new-password"/></label>
            </div>
            <button disabled={task.busy}>Create account</button>
        </form>
        <div className="two-columns">
            {(['admins','officers'] as const).map(role => <section className="panel section-stack" key={role}>
                <h3>{role === 'admins' ? 'Admins' : 'Officers'}</h3>
                {accounts?.[role].length ? <ul className="plain-list">{accounts[role].map(username => <li key={username}>{username}</li>)}</ul> : <p>{accounts ? 'No accounts.' : 'Loading accounts…'}</p>}
            </section>)}
        </div>
    </section>;
}

function ProgramSetup({ program, onCreate }: { program?: Program; onCreate: (program: Program) => void }): ReactNode {
    const task = useTask();
    const [meals, setMeals] = useState<Meal[]>([]), [officers, setOfficers] = useState<OfficerAssignment[]>([]);
    const [staff, setStaff] = useState<string[]>([]);
    async function load(current: Program): Promise<void> {
        const [scheduled, assigned, accounts] = await Promise.all([
            api<Meal[]>(programApi(current) + '/meals'), api<OfficerAssignment[]>(programApi(current) + '/officers'), api<AccountsList>('/api/accounts'),
        ]);
        setMeals(scheduled); setOfficers(assigned); setStaff(accounts.officers);
    }
    useEffect(() => { if (program) void load(program).catch(error => task.setError(message(error))); }, [program?.id]);
    function create(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const form = event.currentTarget, data = new FormData(form);
        void task.run(async () => {
            const created = await api<Program>(FEEDING_API + '/programs', 'POST', {
                name: field(data, 'name'), timezone: field(data, 'timezone'), startsOn: field(data, 'startsOn'), endsOn: field(data, 'endsOn'),
            });
            onCreate(created);
            form.reset();
        }, 'Program created.');
    }
    function addMeal(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        if (!program) return;
        const form = event.currentTarget, data = new FormData(form);
        void task.run(async () => {
            await api(programApi(program) + '/meals', 'POST', { name: field(data, 'meal'), serviceDate: field(data, 'date') });
            await load(program);
            form.reset();
        }, 'Meal scheduled.');
    }
    function officerAction(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        if (!program) return;
        const data = new FormData(event.currentTarget), username = field(data, 'officer'), selection = field(data, 'action');
        void task.run(async () => {
            if (selection === 'suspend') await api(FEEDING_API + '/officers/suspend', 'POST', { username });
            else await api(programApi(program) + '/officers', 'PUT', { username, active: selection === 'assign' });
            await load(program);
        }, 'Officer access updated.');
    }
    return <section className="section-stack">
        <h2>Program setup</h2>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={create}>
            <h3>Create a program</h3>
            <div className="field-grid">
                <label>Program name<input name="name" required maxLength={100}/></label>
                <label>Program timezone<input name="timezone" defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} required/></label>
                <label>First service date<input name="startsOn" type="date" required/></label>
                <label>Last service date<input name="endsOn" type="date" required/></label>
            </div>
            <button disabled={task.busy}>Create program</button>
        </form>
        {program && <div className="two-columns">
            <section className="panel section-stack">
                <h3>Meal sessions</h3>
                <form className="section-stack" onSubmit={addMeal}>
                    <div className="field-grid">
                        <label>Meal name<input name="meal" placeholder="Lunch" required/></label>
                        <label>Service date<input name="date" type="date" min={program.startsOn} max={program.endsOn} defaultValue={program.startsOn} required/></label>
                    </div>
                    <button disabled={task.busy}>Add meal</button>
                </form>
                {meals.length > 0 && <ul className="plain-list">{meals.map(meal => <li key={meal.id}>{meal.name} <span className="muted">{meal.serviceDate}</span></li>)}</ul>}
            </section>
            <section className="panel section-stack">
                <h3>Officer access</h3>
                <form className="section-stack" onSubmit={officerAction}>
                    <div className="field-grid">
                        <label>Officer<select name="officer" required><option value="">Choose an officer</option>{staff.map(username => <option key={username}>{username}</option>)}</select></label>
                        <label>Action<select name="action"><option value="assign">Assign to program</option><option value="unassign">Remove from program</option><option value="suspend">Suspend staff account</option></select></label>
                    </div>
                    <button disabled={task.busy || !staff.length}>Save officer access</button>
                </form>
                {officers.length > 0 && <ul className="plain-list">{officers.map(officer => <li key={officer.username}>{officer.username} <span className="muted">{officer.active ? 'Assigned' : 'Inactive'}</span></li>)}</ul>}
            </section>
        </div>}
    </section>;
}

const stockFields: [keyof PrintStock, string][] = [
    ['sheetWidth','Sheet width (mm)'],['sheetHeight','Sheet height (mm)'],['width','Label width (mm)'],['height','Label height (mm)'],
    ['left','Left margin (mm)'],['top','Top margin (mm)'],['columnGap','Column gap (mm)'],['rowGap','Row gap (mm)'],
    ['columns','Columns'],['rows','Rows'],['seamInset','Seam inset (mm)'],
];
const wristbandFields = stockFields.filter(([key]) => key !== 'columns' && key !== 'columnGap');
function Participants({ program }: { program: Program }): ReactNode {
    const task = useTask(), path = programApi(program);
    const [participants, setParticipants] = useState<Participant[]>([]), [selected, setSelected] = useState<string[]>([]);
    const [kind, setKind] = useState<PrintKind>('card'), [stocks, setStocks] = useState(sampleStock);
    const [search, setSearch] = useState(''), [issued, setIssued] = useState<Label | null>(null);
    const attempt = useRef<{ key: string; requestId: string } | null>(null);
    async function load(): Promise<void> { setParticipants(await api<Participant[]>(path + '/participants')); }
    useEffect(() => { void load().catch(error => task.setError(message(error))); }, [path]);
    function submit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const form = event.currentTarget, data = new FormData(form), name = field(data, 'name'), existingPublicId = field(data, 'existingId').toUpperCase();
        const input = existingPublicId ? { existingPublicId } : { name };
        const key = JSON.stringify(input);
        if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
        const { requestId } = attempt.current;
        void task.run(async () => {
            const row = await api<Label>(path + '/participants', 'POST', { requestId, ...input });
            await load();
            attempt.current = null;
            setIssued(row); setSelected([row.enrollmentId]); form.reset();
        }, 'Participant registered.');
    }
    function print(): void {
        void task.run(async () => {
            const pdf = await apiPdf(path + '/print', { kind, stock: stocks[kind], selected });
            const url = URL.createObjectURL(pdf), download = document.createElement('a');
            download.href = url; download.download = 'feeding-' + kind + '.pdf'; download.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        }, 'PDF downloaded. Print at actual size (100%).');
    }
    const matches = participants.filter(row => (row.name + ' ' + row.publicId).toLowerCase().includes(search.toLowerCase().trim()));
    return <section className="section-stack">
        <h2>Participants</h2>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={submit}>
            <h3>Register a participant</h3>
            <div className="field-grid">
                <label>Approved label name<input name="name" maxLength={100} placeholder="Name to print on the label"/></label>
                <label>Existing public ID (optional)<input name="existingId" placeholder="FP-0142"/></label>
            </div>
            <button disabled={task.busy}>Register participant</button>
            {issued && <p className="receipt">{issued.name} <strong>{issued.publicId}</strong></p>}
        </form>
        <div className="two-columns">
            <section className="panel section-stack">
                <h3>Program roster</h3>
                <label>Search roster<input type="search" value={search} onChange={event => setSearch(event.target.value)}/></label>
                {matches.length ? <ul className="plain-list roster-list">{matches.map(row => <li key={row.enrollmentId}>
                    <label className="check-row"><input type="checkbox" checked={selected.includes(row.enrollmentId)}
                        onChange={event => setSelected(values => event.target.checked ? [...values, row.enrollmentId] : values.filter(id => id !== row.enrollmentId))}/>
                        <span>{row.name} <span className="muted">{row.publicId}</span></span></label>
                </li>)}</ul> : <p>No participants found.</p>}
            </section>
            <section className="panel section-stack">
                <h3>Print labels</h3>
                <label>Label format<select value={kind} onChange={event => setKind(event.target.value === 'card' ? 'card' : 'wristband')}>
                    <option value="card">ID card</option><option value="wristband">Wristband label</option>
                </select></label>
                <details><summary>Adjust dimensions for your stock</summary>
                    <div className="field-grid">
                        {(kind === 'wristband' ? wristbandFields : stockFields).map(([key, label]) => <label key={key}>{label}<input type="number" min={0} max={1000}
                            step={key === 'columns' || key === 'rows' ? '1' : '0.1'} value={stocks[kind][key]}
                            onChange={event => setStocks(current => ({ ...current, [kind]: { ...current[kind], [key]: Number(event.target.value) } }))}/></label>)}
                    </div>
                </details>
                <p className="muted">{kind === 'wristband' && 'Wristbands print one participant per row. Cut along the dotted lines. '}Measure your stock before printing at 100% scale.</p>
                <button onClick={print} disabled={task.busy || !selected.length || selected.length > 100}>Download PDF ({selected.length} selected)</button>
            </section>
        </div>
    </section>;
}

function Logs({ program }: { program: Program }): ReactNode {
    const task = useTask(), path = programApi(program);
    const [data, setData] = useState<LedgerPage | null>(null), [meals, setMeals] = useState<Meal[]>([]);
    const [query, setQuery] = useState(new URLSearchParams()), [review, setReview] = useState<LogRow | null>(null), [decision, setDecision] = useState('keep');
    async function load(params: URLSearchParams): Promise<void> { setData(await api<LedgerPage>(path + '/logs?' + params)); }
    useEffect(() => {
        void load(new URLSearchParams()).catch(error => task.setError(message(error)));
        void api<Meal[]>(path + '/meals').then(setMeals, error => task.setError(message(error)));
    }, [path]);
    function filter(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const next = new URLSearchParams();
        for (const [key,value] of new FormData(event.currentTarget)) if (typeof value === 'string' && value.trim()) next.set(key,value.trim());
        setQuery(next);
        void task.run(() => load(next));
    }
    function submitReview(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        if (!review) return;
        const fields = new FormData(event.currentTarget);
        void task.run(async () => {
            await api(path + '/reviews', 'POST', { eventId: review.id, decision, reason: field(fields, 'reason'),
                ...(decision === 'quantity' ? { quantity: Number(fields.get('quantity')) } : {}) });
            await load(query); setReview(null);
        }, 'Review saved and totals updated.');
    }
    return <section className="section-stack">
        <h2>Distribution log</h2>
        <Notices {...task}/>
        {data && <div className="two-columns">
            <section className="metric-panel section-stack">
                <span>Unique people served</span><strong>{data.totals.people.toLocaleString()}</strong>
                {data.totals.byDay.length > 0 && <ul className="plain-list">{data.totals.byDay.map(day => <li key={day.serviceDate}>{day.serviceDate} <b>{day.people} {day.people === 1 ? 'person' : 'people'}</b></li>)}</ul>}
            </section>
            <section className="panel section-stack">
                <h3>Packages by meal</h3>
                {data.totals.byMeal.length ? <ul className="plain-list">{data.totals.byMeal.map(meal => <li key={meal.serviceDate + meal.meal}>
                    {meal.serviceDate} · {meal.meal} <b>{meal.packages}</b>
                </li>)}</ul> : <p>No confirmed handovers yet.</p>}
            </section>
        </div>}
        <form className="panel section-stack" onSubmit={filter}>
            <div className="field-grid">
                <label>Date<input name="date" type="date"/></label>
                <label>Meal<select name="mealId"><option value="">All meals</option>{meals.map(meal => <option key={meal.id} value={meal.id}>{meal.serviceDate} · {meal.name}</option>)}</select></label>
                <label>Participant name or ID<input name="participant"/></label>
                <label>Officer username<input name="officer"/></label>
                <label>Receipt ID<input name="receipt"/></label>
            </div>
            <button disabled={task.busy}>Filter log</button>
        </form>
        {review && <form className="panel section-stack" onSubmit={submitReview}>
            <h3>Review {review.participant ?? review.lookupId}’s handover</h3>
            <div className="field-grid">
                <label>Decision<select value={decision} onChange={event => setDecision(event.target.value)}><option value="keep">Uphold handover</option><option value="void">Void entry</option><option value="quantity">Correct quantity</option></select></label>
                {decision === 'quantity' && <label>Actual quantity<input name="quantity" type="number" min={1} max={1000} required defaultValue={review.quantity ?? 1}/></label>}
                <label>Reason<input name="reason" maxLength={100} required/></label>
            </div>
            <div className="button-row"><button disabled={task.busy}>Save review</button><button type="button" className="secondary" onClick={() => setReview(null)}>Cancel</button></div>
        </form>}
        <section className="panel section-stack">
            <h3>Scans and handovers</h3>
            {data?.rows.length ? <div className="table-wrap"><table>
                <thead><tr><th>Participant</th><th>Service meal</th><th>Original time</th><th>Officer and device</th><th>Record</th></tr></thead>
                <tbody>{data.rows.map(row => <tr key={row.id}>
                    <td>{row.participant ?? 'Unresolved lookup'}<small>{row.lookupId}</small></td><td>{row.meal}<small>{row.serviceDate}</small></td>
                    <td>{formatProgramTime(row.capturedAt, program.timezone)}<small>Received {formatProgramTime(row.receivedAt, program.timezone)}</small></td>
                    <td>{row.officer}<small>{row.device}</small></td><td>{row.kind === 'scan' ? 'Scan' : row.effectiveQuantity + ' packages'}
                        {row.needsReview && <small className="warning">{row.clockWarning ? 'Check device time' : 'Repeat serving to review'}</small>}
                        {row.recoveredBy && <small>Recovered by {row.recoveredBy} · {row.recoveryReason}</small>}
                        <details><summary>Receipt and reviews</summary><code>{row.id}</code>
                            {row.parentId && <small>Scan {row.parentId}</small>}
                            {row.reviews.map(entry => <small key={entry.id}>{entry.decision} · {entry.reviewer} · {entry.reason} · {formatProgramTime(entry.reviewedAt, program.timezone)}</small>)}
                        </details>
                        {row.kind === 'handover' && <button className="secondary compact" onClick={() => { setReview(row); setDecision('keep'); }}>Review</button>}
                    </td>
                </tr>)}</tbody>
            </table></div> : <p>{data ? 'No records match.' : 'Loading records…'}</p>}
            <div className="button-row">
                {Number(query.get('offset') ?? 0) > 0 && <button className="secondary" disabled={task.busy} onClick={() => {
                    const next = new URLSearchParams(query); next.set('offset', String(Math.max(0, Number(next.get('offset')) - 50))); setQuery(next); void task.run(() => load(next));
                }}>Previous page</button>}
                {data?.nextOffset != null && <button className="secondary" disabled={task.busy} onClick={() => {
                    const next = new URLSearchParams(query); next.set('offset', String(data.nextOffset)); setQuery(next); void task.run(() => load(next));
                }}>Next page</button>}
            </div>
        </section>
    </section>;
}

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
                    <small>{formatProgramTime(row.capturedAt, program.timezone)} · {row.id}</small></li>)}</ul>
                <label>Recovery reason<input name="reason" required maxLength={100}/></label>
                <div className="button-row"><button disabled={task.busy}>Apply recovery</button><button className="secondary" type="button" onClick={() => setPreview(null)}>Cancel</button></div>
            </form>}
        </section>
    </section>;
}

const pages = ['Distribution log', 'Participants', 'Accounts', 'Program setup', 'Devices'] as const;
type Page = typeof pages[number];
export function Admin(): ReactNode {
    const [programs, setPrograms] = useState<Program[]>([]), [selected, setSelected] = useState('');
    const [page, setPage] = useState<Page>('Distribution log'), [error, setError] = useState('');
    const current = programs.find(program => program.id === selected);
    useEffect(() => {
        let live = true;
        void api<Program[]>(FEEDING_API + '/programs').then(rows => {
            if (!live) return;
            setPrograms(rows); setSelected(rows[0]?.id ?? '');
            if (!rows.length) setPage(current => current === 'Distribution log' ? 'Program setup' : current);
        }, cause => { if (live) setError(message(cause)); });
        return () => { live = false; };
    }, []);
    function created(program: Program): void { setPrograms(rows => [program, ...rows]); setSelected(program.id); }
    return <div className="admin-layout">
        <aside className="sidebar">
            <label>Program<select value={selected} onChange={event => setSelected(event.target.value)}>
                {!programs.length && <option value="">No programs</option>}
                {programs.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
            </select></label>
            <nav aria-label="Admin navigation">{pages.map(name => <button key={name} className={page === name ? 'selected' : ''} aria-current={page === name ? 'page' : undefined} onClick={() => setPage(name)}>{name}</button>)}</nav>
        </aside>
        <main className="admin-content">
            {error && <p className="notice error" role="alert">{error}</p>}
            {page === 'Accounts' ? <Accounts/> : page === 'Program setup' ? <ProgramSetup key={current?.id} program={current} onCreate={created}/>
                : current ? <div key={current.id}><p className="muted program-caption">{current.name} · {current.startsOn} to {current.endsOn} · {current.timezone}</p>
                    {page === 'Participants' ? <Participants program={current}/> : page === 'Devices' ? <Devices program={current}/> : <Logs program={current}/>}
                </div> : <section className="panel"><p>Create a program to start registering participants and recording meals.</p><button onClick={() => setPage('Program setup')}>Program setup</button></section>}
        </main>
    </div>;
}
