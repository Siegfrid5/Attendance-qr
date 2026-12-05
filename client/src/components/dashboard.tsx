// Tailored IT/admin workspaces; no general SQL or privileged host credentials.
import { useEffect, useState } from 'react';
import type { ModuleDescriptor } from '../../../server/runtime.ts';
import type { CleanupManifest } from '../../../core/storage/cleanup.ts';
import { api, message } from '../api/client.ts';
import { useAuth } from '../auth/context.tsx';
import type { ManagementTarget } from '../auth/context.tsx';
import { ContentModule } from './posts.tsx';
import { moduleViews } from '../modules.ts';
import { AccountManager } from './accounts.tsx';
import { ErrorNotice, Empty } from './common.tsx';
interface LogRow {
    id: string;
    actor_uid: string | null;
    action: string;
    module: string | null;
    target_uid: string | null;
    timestamp: string;
    outcome: string;
    event_class: string;
    event_kind: string;
    ip: string | null;
    session_id: string | null;
}
function Logs() {
    const [rows, setRows] = useState<LogRow[]>([]), [error, setError] = useState('');
    const load = async (before?: string) => {
        try {
            setRows(await api<LogRow[]>('/api/overwatch/logs' + (before ? '?before=' + before : '')));
            setError('');
        }
        catch (e) {
            setError(message(e));
        }
    };
    useEffect(() => { void load(); }, []);
    return <section><h2>Audit log</h2><ErrorNotice text={error}/><div className="table-scroll"><table><thead><tr><th>Time</th><th>Actor / action</th><th>Module / target</th><th>Class / outcome</th><th>Context</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td>{new Date(row.timestamp).toLocaleString()}</td><td>{row.actor_uid ?? 'Unknown'}<br />{row.action}</td><td>{row.module ?? '\u2014'}<br />{row.target_uid ?? '\u2014'}</td><td>{row.event_class} / {row.outcome}</td><td>{row.ip ?? 'No IP'}<details><summary>Session reference</summary>{row.session_id ?? 'None'}</details></td></tr>)}</tbody></table></div><div className="actions"><button onClick={() => load()}>Latest</button><button className="secondary" disabled={!rows.length} onClick={() => load(rows.at(-1)!.id)}>Older</button></div></section>;
}
function Cleanup() {
    const [candidates, setCandidates] = useState<{
        posts: {
            uid: string;
            revision: string;
        }[];
        versions: {
            id: string;
            postUid: string;
        }[];
    }>({ posts: [], versions: [] }), [posts, setPosts] = useState<string[]>([]), [versions, setVersions] = useState<string[]>([]), [preview, setPreview] = useState<{
        manifest: CleanupManifest;
        confirmation: string;
    } | null>(null), [confirmed, setConfirmed] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
    const load = async () => {
        try {
            setCandidates(await api('/api/overwatch/cleanup'));
        }
        catch (e) {
            setError(message(e));
        }
    };
    useEffect(() => { void load(); }, []);
    const toggle = (list: string[], value: string) => list.includes(value) ? list.filter(v => v !== value) : [...list, value];
    return <section><h2>Reviewed cleanup</h2><p>Permanent removal requires soft deletion first. History targets are suggestions. Batches include cascaded versions and audits.</p><ErrorNotice text={error}/>{notice && <p className="notice" role="status">{notice}</p>}<div className="two-columns"><div><h3>Soft-deleted posts</h3>{candidates.posts.map(p => <label className="check" key={p.uid}><input type="checkbox" checked={posts.includes(p.uid)} onChange={() => { setPosts(toggle(posts, p.uid)); setPreview(null); }}/>{p.uid}</label>)}</div><div><h3>Old-version candidates</h3>{candidates.versions.map(v => <label className="check" key={v.id}><input type="checkbox" checked={versions.includes(v.id)} onChange={() => { setVersions(toggle(versions, v.id)); setPreview(null); }}/>Version {v.id} / {v.postUid}</label>)}</div></div>
 <button disabled={!posts.length && !versions.length} onClick={async () => {
            try {
                setPreview(await api('/api/overwatch/cleanup/preview', 'POST', { selection: { posts, versions } }));
                setConfirmed(false);
                setError('');
            }
            catch (e) {
                setError(message(e));
            }
        }}>Preview cleanup</button>
 {preview && <div className="panel"><h3>Exact cleanup preview</h3><pre>{JSON.stringify(preview.manifest, null, 2)}</pre><label className="check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>I reviewed this exact selection and understand removal is permanent.</label><button className="danger" disabled={!confirmed} onClick={async () => {
                try {
                    await api('/api/overwatch/cleanup/confirm', 'POST', { confirmation: preview.confirmation });
                    setPreview(null);
                    setPosts([]);
                    setVersions([]);
                    setNotice('Selected data purged. Files are queued for bounded host cleanup; audit logs are preserved.');
                    await load();
                }
                catch (e) {
                    setError(message(e));
                }
            }}>Confirm permanent cleanup</button></div>}</section>;
}
function protectionLabel(profile: ManagementTarget['gatewayProfile']): string {
    switch (profile) {
        case null: return 'Integrated local';
        case 'direct': return 'Direct IT login';
        case 'cloudflare': return 'Cloudflare Access';
        default: throw new Error('Unknown Overwatch protection');
    }
}
export function Dashboard({ it = false }: {
    it?: boolean;
}): import('react').ReactNode {
    const { actor, management } = useAuth(), [tab, setTab] = useState('modules'), [modules, setModules] = useState<ModuleDescriptor[]>([]), [stored, setStored] = useState<{
        id: string;
        name: string;
        available: boolean;
    }[]>([]), [selected, setSelected] = useState(''), [error, setError] = useState('');
    useEffect(() => {
        api<ModuleDescriptor[]>('/api/modules').then(setModules).catch(e => setError(message(e)));
        if (it)
            api<typeof stored>('/api/overwatch/modules').then(setStored).catch(e => setError(message(e)));
    }, [it]);
    if (!actor || (it ? actor.role !== 'IT' : actor.role !== 'IT' && actor.role !== 'admin'))
        return <Empty>This workspace requires authorized sign-in.</Empty>;
    const selectedModule = modules.find(module => module.id === selected);
    const View = selectedModule?.dataTypes.length ? ContentModule : moduleViews.get(selected);
    return <section><p className="eyebrow">Dovetail / {it ? 'Overwatch' : 'Administration'}</p><h1>{it ? 'IT dashboard' : 'Admin panel'}</h1><p>{it ? 'All modules and administrative data, with recoverable changes.' : 'Your configured modules and delegated account controls.'}</p>{it && management && <dl className="panel" aria-label="Overwatch connection"><dt>Installation</dt><dd>{management.installationId}</dd><dt>Access protection</dt><dd>{protectionLabel(management.gatewayProfile)}</dd><dt>Session audience</dt><dd>{management.audience}</dd></dl>}<ErrorNotice text={error}/><nav className="tabs" aria-label="Workspace sections">{['modules', 'accounts', ...(it ? ['logs', 'cleanup'] : [])].map(t => <button className={tab === t ? 'selected' : 'secondary'} key={t} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}</nav>
 {tab === 'modules' && <><div className="module-grid">{modules.map(m => <button className="panel module-choice" key={m.id} onClick={() => setSelected(m.id)}><strong>{m.name}</strong><span>{m.route}</span><small>{m.actions.join(' · ')}</small></button>)}</div>{it && stored.filter(s => !s.available).map(s => <p className="notice" key={s.id}>{s.name}: definition unavailable; stored data retained.</p>)}{selectedModule && View && <View key={selected} module={selectedModule}/>}<p>Open a module page from navigation, or select it here to inspect its data.</p></>}{tab === 'accounts' && <AccountManager />}{tab === 'logs' && it && <Logs />}{tab === 'cleanup' && it && <Cleanup />}</section>;
}
