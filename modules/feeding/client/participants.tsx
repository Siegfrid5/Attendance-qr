import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, apiPdf, message } from '../../../client/src/api/client.ts';
import type { Label, Participant, Program } from './contracts.ts';
import { columnsPerRow, labelsPerPage, sampleStock } from './print-stock.ts';
import type { PrintKind, PrintStock } from './print-stock.ts';
import { field, Notices, programApi, useTask } from './admin-common.tsx';

const stockFields: [keyof PrintStock, string][] = [
    ['sheetWidth','Sheet width (mm)'],['sheetHeight','Sheet height (mm)'],['width','Label width (mm)'],['height','Label height (mm)'],
    ['left','Left margin (mm)'],['top','Top margin (mm)'],['columnGap','Column gap (mm)'],['rowGap','Row gap (mm)'],
    ['columns','Columns'],['rows','Rows'],['seamInset','Seam inset (mm)'],
];
const wristbandFields = stockFields.filter(([key]) => key !== 'columns' && key !== 'columnGap');
type Registration = 'new' | 'existing';

export function Participants({ program, labelsOnly }: { program: Program; labelsOnly: boolean }): ReactNode {
    const task = useTask(), path = programApi(program);
    const [participants, setParticipants] = useState<Participant[]>([]), [selected, setSelected] = useState<string[]>([]);
    const [kind, setKind] = useState<PrintKind>('wristband'), [stocks, setStocks] = useState(sampleStock);
    const [search, setSearch] = useState(''), [mode, setMode] = useState<Registration>('new');
    const [issued, setIssued] = useState<{ label: Label; mode: Registration } | null>(null);
    const formRef = useRef<HTMLFormElement>(null);
    const attempt = useRef<{ key: string; requestId: string } | null>(null);
    async function load(): Promise<void> { setParticipants(await api<Participant[]>(path + '/participants')); }
    useEffect(() => { void load().catch(cause => task.setError(message(cause))); }, [path]);
    function submit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const form = event.currentTarget, data = new FormData(form);
        const input = mode === 'existing' ? { existingPublicId: field(data, 'existingId').toUpperCase() } : { name: field(data, 'name') };
        const key = JSON.stringify(input);
        if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
        const { requestId } = attempt.current;
        void task.run(async () => {
            const label = await api<Label>(path + '/participants', 'POST', { requestId, ...input });
            setIssued({ label, mode });
            setSelected(values => values.includes(label.enrollmentId) ? values : [...values, label.enrollmentId]);
            await load();
            attempt.current = null;
            form.reset();
        });
    }
    function registerAnother(): void {
        setIssued(null); setMode('new'); formRef.current?.reset();
        requestAnimationFrame(() => formRef.current?.querySelector<HTMLInputElement>('input[name="name"]')?.focus());
    }
    function print(format: PrintKind, ids: string[]): void {
        void task.run(async () => {
            const pdf = await apiPdf(path + '/print', { kind: format, stock: stocks[format], selected: ids });
            const url = URL.createObjectURL(pdf), download = document.createElement('a');
            download.href = url; download.download = 'feeding-' + format + '.pdf'; download.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
            try { await api(path + '/labels-downloaded', 'PUT'); }
            catch (cause) { throw new Error('PDF downloaded. Could not update the checklist. ' + message(cause)); }
        }, 'PDF downloaded.');
    }
    const matches = participants.filter(row => (row.name + ' ' + row.publicId).toLowerCase().includes(search.toLowerCase().trim()));
    const stock = stocks[kind], columns = columnsPerRow(kind, stock), capacity = labelsPerPage(kind, stock);
    const pageCount = capacity > 0 ? Math.ceil(selected.length / capacity) : 0;
    const paper = stock.sheetWidth === 210 && stock.sheetHeight === 297 ? 'A4' : 'custom';
    const formatName = kind === 'wristband' ? 'wristband' : 'ID card';
    const countLabel = selected.length ? `${selected.length} ${formatName}${selected.length === 1 ? '' : 's'}` : formatName + 's';
    return <section className="section-stack">
        <h1>{labelsOnly ? 'Download labels' : 'Participants'}</h1>
        <Notices {...task}/>
        {!labelsOnly && <form ref={formRef} className="panel section-stack" onSubmit={submit}>
            <h2>Register a participant</h2>
            <div className="button-row">
                <button type="button" className={mode === 'new' ? undefined : 'secondary'} aria-pressed={mode === 'new'} onClick={() => setMode('new')}>New participant</button>
                <button type="button" className={mode === 'existing' ? undefined : 'secondary'} aria-pressed={mode === 'existing'} onClick={() => setMode('existing')}>Already has an ID</button>
            </div>
            {mode === 'new' ? <label key="new">Name to print on the label<input name="name" maxLength={100} required/></label>
                : <label key="existing">Printed participant ID<input name="existingId" placeholder="FP-0142" autoCapitalize="characters" required pattern="[Ff][Pp]-[0-9]{4,19}"/></label>}
            <button disabled={task.busy}>{mode === 'new' ? 'Register participant' : 'Add to this program'}</button>
        </form>}
        {!labelsOnly && issued && <section className="panel section-stack" aria-label="Registration complete">
            <p className="receipt" role="status"><span>{issued.label.name} {issued.mode === 'new' ? 'registered' : 'added to this program'} · <strong>{issued.label.publicId}</strong></span></p>
            <div className="button-row">
                <button disabled={task.busy} onClick={() => print('wristband', [issued.label.enrollmentId])}>Download wristband (PDF)</button>
                <button className="secondary" onClick={registerAnother}>Register another participant</button>
            </div>
            <p className="muted">Print at actual size (100%).</p>
        </section>}
        <div className="two-columns">
            <section className="panel section-stack">
                <h2>Program roster</h2>
                <label>Search roster<input type="search" value={search} onChange={event => setSearch(event.target.value)}/></label>
                {matches.length ? <ul className="plain-list roster-list">{matches.map(row => <li key={row.enrollmentId}>
                    <label className="check-row"><input type="checkbox" checked={selected.includes(row.enrollmentId)}
                        onChange={event => setSelected(values => event.target.checked ? [...values, row.enrollmentId] : values.filter(id => id !== row.enrollmentId))}/>
                        <span>{row.name} <span className="muted">{row.publicId}</span></span></label>
                </li>)}</ul> : <p>No participants found.</p>}
            </section>
            <section className="panel section-stack">
                <h2>Print labels</h2>
                <label>Label format<select value={kind} onChange={event => setKind(event.target.value === 'card' ? 'card' : 'wristband')}>
                    <option value="wristband">Wristband label</option><option value="card">ID card</option>
                </select></label>
                <details><summary>Adjust dimensions for your stock</summary>
                    <div className="field-grid">
                        {(kind === 'wristband' ? wristbandFields : stockFields).map(([key, label]) => <label key={key}>{label}<input type="number" min={0} max={1000}
                            step={key === 'columns' || key === 'rows' ? '1' : '0.1'} value={stock[key]}
                            onChange={event => setStocks(current => ({ ...current, [kind]: { ...current[kind], [key]: Number(event.target.value) } }))}/></label>)}
                    </div>
                </details>
                {selected.length > 0 && pageCount > 0 && <p className="label-preview" role="status">{countLabel} · {pageCount} {paper} {pageCount === 1 ? 'page' : 'pages'} · {columns} {columns === 1 ? 'participant' : 'participants'} per row</p>}
                <p className="muted">{kind === 'wristband' && 'Cut along the dotted lines. '}Print at actual size (100%).</p>
                {!selected.length && <p className="muted" id="label-selection">Select at least one participant to download labels.</p>}
                {selected.length > 100 && <p className="notice" id="label-selection">Select up to 100 participants per PDF.</p>}
                <button onClick={() => print(kind, selected)} disabled={task.busy || !selected.length || selected.length > 100 || pageCount <= 0}
                    aria-describedby={!selected.length || selected.length > 100 ? 'label-selection' : undefined}>Download {countLabel} (PDF)</button>
            </section>
        </div>
    </section>;
}
