// Only service-approved account attributes are editable. Grants remain developer configuration.
import { useEffect, useState } from 'react';
import type { PublicAccount } from '../../../core/accounts/account.model.ts';
import type { UpdateAccountInput } from '../../../core/lib/validate.ts';
import { api, message } from '../api/client.ts';
import { ErrorNotice } from './common.tsx';
import { useAuth } from '../auth/context.tsx';
export function accountChanges(previous: PublicAccount, next: Pick<PublicAccount, 'username' | 'role' | 'subset' | 'status'> & { password?: string }): UpdateAccountInput {
    const changes: UpdateAccountInput = {};
    for (const key of ['username', 'role', 'subset', 'status'] as const) {
        if (next[key] !== previous[key]) Object.assign(changes, { [key]: next[key] });
    }
    if (next.password) changes.password = next.password;
    if (['role', 'subset', 'status'].some(key => Object.hasOwn(changes, key)))
        changes.expected = { role: previous.role, subset: previous.subset, status: previous.status };
    return changes;
}
export function AccountManager() {
    const { actor } = useAuth(), [rows, setRows] = useState<PublicAccount[]>([]), [error, setError] = useState(''), [open, setOpen] = useState(false), [editing, setEditing] = useState<PublicAccount | null>(null), [username, setUsername] = useState(''), [password, setPassword] = useState(''), [role, setRole] = useState('member'), [subset, setSubset] = useState(''), [status, setStatus] = useState('active');
    const load = async () => {
        try {
            setRows(await api<PublicAccount[]>('/api/accounts?includeDeleted=true'));
            setError('');
        }
        catch (e) {
            setError(message(e));
        }
    };
    useEffect(() => { void load(); }, []);
    const edit = (row: PublicAccount | null) => { setEditing(row); setUsername(row?.username ?? ''); setPassword(''); setRole(row?.role ?? 'member'); setSubset(row?.subset ?? ''); setStatus(row?.status ?? 'active'); setOpen(true); };
    return <section><div className="section-heading"><h2>Accounts</h2><button onClick={() => edit(null)}>Create account</button></div><p>Grants and subsets are developer configuration. IT remains the protected seat.</p><ErrorNotice text={error}/>{open && <form className="panel" onSubmit={async (e) => {
                e.preventDefault();
                try {
                    const draft = { username, role: role as PublicAccount['role'], subset: role === 'admin' && subset ? subset : null, status: status as PublicAccount['status'], ...(password ? { password } : {}) };
                    const input = editing ? accountChanges(editing, draft) : draft;
                    if (Object.keys(input).length)
                        await api(editing ? '/api/accounts/' + encodeURIComponent(editing.uid) : '/api/accounts', editing ? 'PATCH' : 'POST', input);
                    setOpen(false);
                    setPassword('');
                    await load();
                }
                catch (e) {
                    setError(message(e));
                }
            }}><h3>{editing ? 'Edit account' : 'New account'}</h3><label>Account username<input required value={username} onChange={e => setUsername(e.target.value)}/></label><label>{editing ? 'New password (optional)' : 'Account password'}<input type="password" required={!editing} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}/></label><label>Role<select aria-label="Role" disabled={editing?.role === 'IT'} value={role} onChange={e => setRole(e.target.value)}>{editing?.role === 'IT' && <option>IT</option>}<option value="admin">admin</option><option value="member">member</option><option value="view-only">view-only</option></select></label>{role === 'admin' && <label>Subset ID (optional)<input value={subset} onChange={e => setSubset(e.target.value)}/></label>}<label>Status<select aria-label="Status" disabled={editing?.role === 'IT'} value={status} onChange={e => setStatus(e.target.value)}><option>active</option><option>suspended</option><option>deleted</option></select></label><div className="actions"><button>Save account</button><button type="button" className="secondary" onClick={() => { setOpen(false); setPassword(''); }}>Cancel</button></div></form>}
 <div className="table-scroll"><table><thead><tr><th>Username</th><th>Role/subset</th><th>Status</th><th>UID</th><th>Actions</th></tr></thead><tbody>{rows.map(row => <tr key={row.uid}><td>{row.username}</td><td>{row.role}{row.subset ? ' / ' + row.subset : ''}</td><td>{row.status}</td><td className="uid">{row.uid}</td><td><button className="secondary" onClick={() => edit(row)}>Edit account {row.username}</button>{row.role !== 'IT' && row.status !== 'deleted' && <button className="danger" onClick={async () => {
                    if (!window.confirm('Soft delete account ' + row.username + '?'))
                        return;
                    try {
                        await api('/api/accounts/' + encodeURIComponent(row.uid), 'DELETE');
                        await load();
                    }
                    catch (e) {
                        setError(message(e));
                    }
                }}>Delete account</button>}</td></tr>)}</tbody></table></div>{actor?.role === 'admin' && <p className="muted">Server-side hierarchy and delegation checks apply to every change.</p>}</section>;
}
