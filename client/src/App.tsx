// Registry metadata drives routes; only client module bindings enter the bundle.
import { useEffect, useState } from 'react';
import { Routes, Route, NavLink, useLocation, Link } from 'react-router';
import { useAuth } from './auth/context.tsx';
import { api, message } from './api/client.ts';
import type { ModuleDescriptor } from '../../server/runtime.ts';
import { ContentModule } from './components/posts.tsx';
import { SignIn } from './components/sign-in.tsx';
import { ErrorNotice } from './components/common.tsx';
import { moduleViews } from './modules.ts';
function UnavailableModule(): import('react').ReactNode { return <p>This module has no page available.</p>; }
function Unknown() {
    const location = useLocation(), [screen, setScreen] = useState('loading');
    useEffect(() => {
        let live = true;
        api<{
            screen: string;
        }>('/api/ui/page?path=' + encodeURIComponent(location.pathname)).then(p => {
            if (live)
                setScreen(p.screen);
        }).catch(() => {
            if (live)
                setScreen('missing');
        });
        return () => { live = false; };
    }, [location.pathname]);
    return screen === 'overwatch-login' ? <SignIn overwatch/> : <section><h1>{screen === 'loading' ? 'Loading…' : 'Page unavailable'}</h1><p>Sign in with an authorized account, or return home.</p><Link to="/">Go home</Link></section>;
}
export function App() {
    const auth = useAuth(), [modules, setModules] = useState<ModuleDescriptor[]>([]), [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        if (auth.ready)
            api<ModuleDescriptor[]>('/api/modules').then(function loaded(next): void {
                if (live) { setModules(next); setError(''); }
            }).catch(function failed(cause: unknown): void { if (live) setError(message(cause)); });
        return function cancel(): void { live = false; };
    }, [auth.ready, auth.generation]);
    if (!auth.ready)
        return <p role="status">Loading session…</p>;
    return <><header className="site-header"><Link className="brand" to="/">Dovetail<span>Developer starter</span></Link><nav aria-label="Main navigation">{modules.map(m => <NavLink key={m.id} to={m.route}>{m.display?.label ?? m.name}</NavLink>)}</nav><div className="session">{auth.actor ? <><span>{auth.actor.username ?? 'Guest'} · {auth.actor.role}</span><button className="secondary" onClick={() => auth.logout().catch(e => setError(message(e)))}>Sign out</button>{auth.actor.username && <button className="secondary" onClick={() => auth.logout(true).catch(e => setError(message(e)))}>Sign out everywhere</button>}</> : <Link to="/sign-in">Sign in</Link>}</div></header><main><ErrorNotice text={error}/><Routes key={auth.generation}>{modules.map(module => { const View = moduleViews.get(module.id) ?? (module.dataTypes.length ? ContentModule : UnavailableModule); return <Route key={module.id} path={module.route} element={<View module={module}/>}/>; })}<Route path="*" element={<Unknown />}/></Routes></main><footer>Dovetail · Developer code and SQL remain in control.</footer></>;
}
