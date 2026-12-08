import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, message } from '../../../client/src/api/client.ts';
import { FEEDING_API } from './contracts.ts';
import { field, Notices, useTask } from './admin-common.tsx';

export function Accounts({ onOfficerCreated }: { onOfficerCreated?: (username: string) => void }): ReactNode {
    const task = useTask();
    const [admins, setAdmins] = useState<string[]>(), [officers, setOfficers] = useState<{ username: string; active: boolean }[]>();
    const [suspension, setSuspension] = useState('');
    async function load(): Promise<void> {
        const [accounts, staff] = await Promise.all([
            api<{ admins: string[] }>('/api/accounts'), api<{ username: string; active: boolean }[]>(FEEDING_API + '/officers'),
        ]);
        setAdmins(accounts.admins); setOfficers(staff);
    }
    useEffect(() => { if (!onOfficerCreated) void load().catch(cause => task.setError(message(cause))); }, [!!onOfficerCreated]);
    function create(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const form = event.currentTarget, data = new FormData(form);
        void task.run(async () => {
            try {
                const { username } = await api<{ username: string }>('/api/accounts', 'POST', {
                    username: field(data, 'username'), role: onOfficerCreated ? 'member' : field(data, 'role'),
                    password: String(data.get('password') ?? ''), status: 'active', subset: null,
                });
                if (onOfficerCreated) onOfficerCreated(username);
                else { await load(); form.reset(); }
            } finally {
                const password = form.elements.namedItem('password');
                if (password instanceof HTMLInputElement) password.value = '';
            }
        }, 'Staff account created.');
    }
    function suspend(): void {
        void task.run(async () => {
            await api(FEEDING_API + '/officers/suspend', 'POST', { username: suspension });
            setSuspension(''); await load();
        }, `${suspension} suspended.`);
    }
    return <section className="section-stack">
        <h1>{onOfficerCreated ? 'Create an officer account' : 'Staff accounts'}</h1>
        <Notices {...task}/>
        <form className="panel section-stack" onSubmit={create}>
            {!onOfficerCreated && <h2>Create staff account</h2>}
            <div className="field-grid">
                <label>Username<input name="username" required autoComplete="off"/></label>
                {!onOfficerCreated && <label>Role<select name="role"><option value="member">Officer</option><option value="admin">Admin</option></select></label>}
                <label>Initial password<input type="password" name="password" required minLength={12} autoComplete="new-password"/></label>
            </div>
            <button disabled={task.busy}>{onOfficerCreated ? 'Create officer and return to assignment' : 'Create account'}</button>
        </form>
        {!onOfficerCreated && <div className="two-columns">
            <section className="panel section-stack">
                <h2>Admins</h2>
                {admins?.length ? <ul className="plain-list">{admins.map(username => <li key={username}>{username}</li>)}</ul>
                    : <p>{admins ? 'No admins.' : 'Loading accounts…'}</p>}
            </section>
            <section className="panel section-stack">
                <h2>Officers</h2>
                {officers?.length ? <ul className="plain-list">{officers.map(({ username, active }) => <li key={username} className="section-stack">
                    <div className="section-heading"><span>{username}</span>{active
                        ? <button className="secondary compact" disabled={task.busy} onClick={() => setSuspension(username)}>Suspend {username}</button>
                        : <span className="pill finished">Suspended</span>}</div>
                    {suspension === username && <div className="notice warning section-stack">
                        <p>Suspend {username}? This signs them out and removes their access to every assigned program.</p>
                        <div className="button-row"><button className="danger" disabled={task.busy} onClick={suspend}>Suspend account</button>
                            <button className="secondary" disabled={task.busy} onClick={() => setSuspension('')}>Keep account active</button></div>
                    </div>}
                </li>)}</ul> : <p>{officers ? 'No officers.' : 'Loading accounts…'}</p>}
            </section>
        </div>}
    </section>;
}
