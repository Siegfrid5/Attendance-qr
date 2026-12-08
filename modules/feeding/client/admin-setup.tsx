import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, message } from '../../../client/src/api/client.ts';
import { FEEDING_API, formatProgramTime, MAX_FOOD_NAME_LENGTH, programStatus } from './contracts.ts';
import type { FoodSuggestion, FoodUnit, Meal, Program, SetupStatus } from './contracts.ts';
import { FoodUnitSelect } from './food-entry.tsx';
import { field, Notices, ProgramBadge, programApi, useTask } from './admin-common.tsx';

type OfficerAssignment = { username: string; active: boolean };
export type ProgramSection = 'overview' | 'schedule' | 'assignment' | 'participants' | 'labels' | 'foods' | 'report' | 'management' | 'devices';

export function CreateProgram({ onCreate }: { onCreate: (program: Program) => void }): ReactNode {
    const task = useTask();
    function create(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void task.run(async () => onCreate(await api<Program>(FEEDING_API + '/programs', 'POST', {
            name: field(data, 'name'), timezone: field(data, 'timezone'), startsOn: field(data, 'startsOn'), endsOn: field(data, 'endsOn'),
        })));
    }
    return <section className="section-stack">
        <h1>Create a program</h1>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={create}>
            <div className="field-grid">
                <label>Program name<input name="name" required maxLength={100}/></label>
                <label>Program timezone<input name="timezone" defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} required/></label>
                <label>First service date<input name="startsOn" type="date" required/></label>
                <label>Last service date<input name="endsOn" type="date" required/></label>
            </div>
            <button disabled={task.busy}>Create program</button>
        </form>
    </section>;
}

export function ProgramOverview({ program, onOpen }: { program: Program; onOpen: (page: ProgramSection) => void }): ReactNode {
    const path = programApi(program);
    const [status, setStatus] = useState<SetupStatus>(), [error, setError] = useState('');
    useEffect(() => {
        const controller = new AbortController();
        void api<SetupStatus>(path + '/setup', 'GET', undefined, undefined, controller.signal)
            .then(setStatus, cause => { if (!controller.signal.aborted) setError(message(cause)); });
        return () => controller.abort();
    }, [path]);
    const finished = programStatus(program) === 'Finished';
    const checklist = status && [
        ['schedule', 'Distribution schedule', status.rounds === 1 ? `${status.firstDate} · ${status.firstRound}` : status.rounds ? `${status.rounds} rounds scheduled` : 'No rounds scheduled', 'Manage schedule'],
        ['assignment', 'Officers', status.officers ? `${status.officers} assigned` : 'No officers assigned', 'Assign an officer'],
        ['participants', 'Participants', status.participants ? `${status.participants} registered` : 'No participants registered', 'Manage participants'],
        ['labels', 'Wristbands and cards', status.labelsDownloaded ? 'PDF downloaded' : status.labelsExported ? 'PDF generated' : `${status.participants} participants available`, 'Choose labels to download'],
        ['foods', 'Food suggestions', status.foods ? `${status.foods} available at the station` : 'Optional', 'Manage food suggestions'],
    ] as const;
    return <section className="section-stack">
        <header className="panel section-stack">
            <div className="section-heading"><h1>{program.name}</h1><ProgramBadge program={program}/></div>
            <p className="muted">{program.startsOn} to {program.endsOn} · {program.timezone}</p>
            <div className="button-row">
                <button className={finished ? undefined : 'secondary'} onClick={() => onOpen('report')}>View report</button>
                <button className="secondary" onClick={() => onOpen('management')}>Manage program</button>
                <button className="secondary" onClick={() => onOpen('devices')}>Devices</button>
            </div>
        </header>
        <h2>Program setup checklist</h2>
        <Notices error={error} feedback=""/>
        {checklist ? <ul className="program-list task-list">{checklist.map(([page, label, progress, action]) => <li className="panel section-heading" key={page}>
            <div><h3>{label}</h3><p className="muted">{progress}</p></div>
            <button className="secondary" onClick={() => onOpen(page)}>{action}</button>
        </li>)}</ul> : !error && <p role="status">Loading program setup…</p>}
    </section>;
}

export function Schedule({ program }: { program: Program }): ReactNode {
    const task = useTask(), path = programApi(program) + '/meals';
    const [rounds, setRounds] = useState<Meal[]>([]);
    async function load(): Promise<void> { setRounds(await api<Meal[]>(path)); }
    useEffect(() => { void load().catch(cause => task.setError(message(cause))); }, [path]);
    function add(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const form = event.currentTarget, data = new FormData(form);
        void task.run(async () => {
            await api(path, 'POST', { name: field(data, 'round'), serviceDate: field(data, 'date') });
            await load();
            const input = form.elements.namedItem('round');
            if (input instanceof HTMLInputElement) { input.value = ''; input.focus(); }
        }, 'Round scheduled.');
    }
    return <section className="section-stack">
        <h1>Distribution schedule</h1>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={add}>
            <div className="field-grid">
                <label>Round name<input name="round" placeholder="Lunch" required maxLength={100}/></label>
                <label>Service date<input name="date" type="date" min={program.startsOn} max={program.endsOn} defaultValue={program.startsOn} required/></label>
            </div>
            <button disabled={task.busy}>Add round</button>
        </form>
        {rounds.length > 0 && <ul className="panel plain-list">{rounds.map(round => <li key={round.id}>{round.name} <span className="muted">{round.serviceDate}</span></li>)}</ul>}
    </section>;
}

export function Assignment({ program, preferredOfficer, onCreateOfficer }: {
    program: Program; preferredOfficer: string; onCreateOfficer: () => void;
}): ReactNode {
    const task = useTask(), path = programApi(program) + '/officers';
    const [officers, setOfficers] = useState<OfficerAssignment[]>([]), [staff, setStaff] = useState<OfficerAssignment[]>([]);
    const [selected, setSelected] = useState(preferredOfficer);
    async function load(): Promise<void> {
        const [assigned, accounts] = await Promise.all([api<OfficerAssignment[]>(path), api<OfficerAssignment[]>(FEEDING_API + '/officers')]);
        setOfficers(assigned); setStaff(accounts);
    }
    useEffect(() => { void load().catch(cause => task.setError(message(cause))); }, [path]);
    const available = staff.filter(officer => officer.active && !officers.some(assigned => assigned.username === officer.username && assigned.active));
    function assign(username: string, active: boolean): void {
        void task.run(async () => {
            await api(path, 'PUT', { username, active });
            await load(); setSelected('');
        }, active ? `${username} assigned.` : `${username} removed from this program.`);
    }
    return <section className="section-stack">
        <h1>Officer assignment</h1>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={event => { event.preventDefault(); assign(selected, true); }}>
            <label>Officer<select value={selected} onChange={event => setSelected(event.target.value)} required>
                <option value="">Choose an officer</option>{available.map(officer => <option key={officer.username}>{officer.username}</option>)}
            </select></label>
            <div className="button-row">
                <button disabled={task.busy || !available.some(officer => officer.username === selected)}>Assign officer to this program</button>
                <button type="button" className="secondary" onClick={onCreateOfficer}>Create an officer account</button>
            </div>
        </form>
        <section className="panel section-stack">
            <h2>Assigned officers</h2>
            {officers.some(officer => officer.active) ? <ul className="plain-list">{officers.filter(officer => officer.active).map(officer => <li className="section-heading" key={officer.username}>
                {officer.username}<button className="secondary compact" aria-label={'Remove officer from this program: ' + officer.username}
                    disabled={task.busy} onClick={() => assign(officer.username, false)}>Remove officer from this program</button>
            </li>)}</ul> : <p>No officers assigned.</p>}
        </section>
    </section>;
}

export function FoodSuggestions({ program }: { program: Program }): ReactNode {
    const task = useTask(), path = programApi(program) + '/foods';
    const [foods, setFoods] = useState<FoodSuggestion[]>([]), [unit, setUnit] = useState<FoodUnit>('pack');
    async function load(): Promise<void> { setFoods(await api<FoodSuggestion[]>(path)); }
    useEffect(() => { void load().catch(cause => task.setError(message(cause))); }, [path]);
    function add(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const form = event.currentTarget, name = field(new FormData(form), 'name');
        void task.run(async () => { await api(path, 'POST', { name, unit }); await load(); form.reset(); }, 'Food suggestion saved.');
    }
    function toggle(food: FoodSuggestion): void {
        void task.run(async () => { await api(path + '/' + food.id, 'PUT', { active: !food.active }); await load(); },
            food.active ? 'Food suggestion archived.' : 'Food suggestion restored.');
    }
    return <section className="section-stack">
        <h1>Food suggestions</h1>
        <p className="muted">Add common foods to suggest at the scanning station. Officers can enter other foods during a handout.</p>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={add}>
            <div className="field-grid"><label>Food name<input name="name" maxLength={MAX_FOOD_NAME_LENGTH} required/></label>
                <label>Unit<FoodUnitSelect value={unit} onChange={setUnit}/></label></div>
            <button disabled={task.busy}>Add food suggestion</button>
        </form>
        {foods.length > 0 && <ul className="panel plain-list">{foods.map(food => <li className="section-heading" key={food.id}>
            <span>{food.name} · {food.unit}{!food.active && <small>Archived</small>}</span>
            <button className="secondary compact" disabled={task.busy} onClick={() => toggle(food)}>{food.active ? 'Archive' : 'Restore'}</button>
        </li>)}</ul>}
    </section>;
}

export function ProgramManagement({ program, onEnd, onReport }: { program: Program; onEnd: (program: Program) => void; onReport: () => void }): ReactNode {
    const task = useTask();
    const [confirm, setConfirm] = useState(false);
    const status = programStatus(program);
    function end(): void {
        void task.run(async () => {
            onEnd(await api<Program>(programApi(program) + '/end', 'PUT'));
            setConfirm(false);
        }, 'Program finished. The report reflects the updated service dates.');
    }
    return <section className="section-stack">
        <h1>Program management</h1>
        <Notices {...task}/>
        <section className="panel section-stack">
            <div className="section-heading"><h2>Program status</h2><ProgramBadge program={program}/></div>
            {program.endedAt && <p>Ended {formatProgramTime(program.endedAt, program.timezone)}</p>}
            {status === 'Ongoing' && (confirm ? <div className="section-stack">
                <h3>End {program.name} now?</h3>
                <p>The last service date becomes today in {program.timezone}. Officers can still sync handouts recorded before the cutoff.</p>
                <div className="button-row"><button className="danger" disabled={task.busy} onClick={end}>End program now</button>
                    <button className="secondary" disabled={task.busy} onClick={() => setConfirm(false)}>Keep program open</button></div>
            </div> : <button className="danger" onClick={() => setConfirm(true)}>End program</button>)}
            {status === 'Finished' && <button onClick={onReport}>View report</button>}
        </section>
    </section>;
}
