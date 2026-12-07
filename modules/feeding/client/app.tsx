import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, ApiError, message, setCredentials } from '../../../client/src/api/client.ts';
import { FEEDING_API } from './contracts.ts';
import { Admin } from './admin.tsx';
import { finishSignOut, loginStaff, networkFailure, onlineStaff } from './auth.ts';
import type { Staff } from './auth.ts';
import { Officer } from './officer.tsx';
import { completeLocalSignOut, getWorkspace, lockWorkspace, signOutPending, workspaceMessages } from './storage.ts';
import type { Workspace } from './storage.ts';
import { validWorkspace } from './sync.ts';

function returnToWorkspace(): void {
    if (location.pathname !== '/feeding') location.replace('/feeding');
}
const fromOffline = (workspace: Workspace): Staff => ({
    uid: workspace.scope.officerUid, username: workspace.officer, role: 'member', status: 'active', subset: null,
});
function signOutMarker(value?: boolean): boolean {
    try {
        if (value !== undefined) {
            if (value) localStorage.setItem('feeding-signout', '1');
            else localStorage.removeItem('feeding-signout');
        }
        return localStorage.getItem('feeding-signout') === '1';
    } catch { return false; }
}

export function FeedingApp(): ReactNode {
    const [actor, setActor] = useState<Staff | null>(null), [ready, setReady] = useState(false);
    const [connected, setConnected] = useState(navigator.onLine), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const [trust, setTrust] = useState(false);
    const serial = useRef(0), signingOut = useRef(false);

    async function startup(): Promise<void> {
        if (signingOut.current) return;
        const request = ++serial.current;
        const saved = await getWorkspace().catch(() => undefined);
        const signout = signOutMarker() || await signOutPending().catch(() => false);
        async function showOffline(): Promise<void> {
            const eligible = saved && !signout && await validWorkspace(saved);
            if (request !== serial.current) return;
            if (saved && !eligible) await lockWorkspace().catch(() => {});
            if (request !== serial.current) return;
            setConnected(false);
            setActor(eligible ? fromOffline(saved) : null);
            if (eligible) returnToWorkspace();
            else setError('Connect to sign in or prepare this phone for offline use.');
        }
        try {
            if (!navigator.onLine) { await showOffline(); return; }
            if (signout) { await lockWorkspace(true); await finishSignOut(); await completeLocalSignOut(); signOutMarker(false); }
            const staff = await onlineStaff();
            if (request !== serial.current) return;
            if (saved && staff?.uid !== saved.scope.officerUid) await lockWorkspace();
            if (saved && staff?.role === 'member' && staff.uid === saved.scope.officerUid) {
                try {
                    await api(FEEDING_API + '/programs/' + saved.program.id + '/changes?after=0&through=0', 'GET', undefined, undefined, AbortSignal.timeout(7000));
                } catch (cause) {
                    if (cause instanceof ApiError && cause.status === 403) {
                        await lockWorkspace();
                        if (request === serial.current) setError('This phone’s program access was revoked. Pending receipts are held for review.');
                    } else throw cause;
                }
            }
            if (request !== serial.current) return;
            setConnected(true); setActor(staff);
            if (staff) returnToWorkspace();
        } catch (cause) {
            if (request !== serial.current) return;
            if (networkFailure(cause)) await showOffline();
            else { setActor(null); setError(message(cause)); }
        } finally { if (request === serial.current) setReady(true); }
    }

    useEffect(() => {
        const online = (): void => { setError(''); void startup(); };
        const offline = (): void => { setConnected(false); };
        const locked = (event: MessageEvent): void => {
            if (event.data !== 'locked') return;
            serial.current++;
            setActor(null); setReady(true); setCredentials(null, null);
        };
        window.addEventListener('online', online); window.addEventListener('offline', offline);
        window.addEventListener('dovetail:session-expired', online);
        workspaceMessages?.addEventListener('message', locked);
        void startup();
        return () => {
            serial.current++;
            window.removeEventListener('online', online); window.removeEventListener('offline', offline);
            window.removeEventListener('dovetail:session-expired', online);
            workspaceMessages?.removeEventListener('message', locked);
        };
    }, []);

    async function onLogin(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget, data = new FormData(form);
        const request = ++serial.current;
        setBusy(true); setError('');
        try {
            if (signOutMarker() || await signOutPending().catch(() => false)) {
                await lockWorkspace(true); await finishSignOut(); await completeLocalSignOut(); signOutMarker(false);
            }
            const staff = await loginStaff(String(data.get('username') ?? ''), String(data.get('password') ?? ''));
            const saved = await getWorkspace().catch(() => undefined);
            if (saved && saved.scope.officerUid !== staff.uid) await lockWorkspace();
            if (trust) {
                try { await api(FEEDING_API + '/devices', 'POST', { label: String(data.get('device') ?? ''), remember: true }); }
                catch (cause) { setError('Signed in. Browser trust could not be saved. ' + message(cause)); }
            }
            if (request === serial.current) {
                setActor(staff); setConnected(true); returnToWorkspace();
            }
        } catch (cause) { setError(networkFailure(cause) ? 'Connection unavailable. Reconnect to sign in.' : message(cause)); }
        finally {
            setBusy(false);
            const password = form.elements.namedItem('password');
            if (password instanceof HTMLInputElement) password.value = '';
        }
    }
    async function signOut(): Promise<void> {
        if (signingOut.current) return;
        signingOut.current = true; serial.current++; signOutMarker(true);
        setActor(null); setBusy(true); setError(''); setCredentials(null, null);
        try {
            await lockWorkspace(true);
            if (navigator.onLine) { await finishSignOut(); await completeLocalSignOut(); signOutMarker(false); }
        } catch (cause) {
            setError(networkFailure(cause) ? 'Signed out on this phone. Reconnect to finish signing out online.'
                : 'Could not finish sign-out. Keep this phone with its current officer and try again.');
        } finally { signingOut.current = false; setBusy(false); }
    }

    return <>
        <header className="site-header">
            <div className="brand"><img src="/feeding-icon-192.png" alt="" width={38} height={38}/> <span>Feeding Program</span></div>
            {actor && <div className="session-label"><span>{actor.username}<small>{actor.role === 'admin' ? 'Admin' : 'Officer'}</small></span><button className="header-action" onClick={() => void signOut()}>Sign out</button></div>}
        </header>
        {!ready ? <main className="login-layout"><p className="notice" role="status">Opening the feeding program…</p></main>
            : actor ? <>
                {error && <p className="notice error session-notice" role="alert">{error}</p>}
                {actor.role === 'admin' ? <Admin/> : <Officer key={actor.uid} actor={actor} connected={connected} onReauthenticate={() => void startup()}/>}
            </> : <main className="login-layout">
                <form className="panel login-card section-stack" onSubmit={event => void onLogin(event)}>
                    <div><h1>Login</h1><p className="muted">Sign in with your staff account.</p></div>
                    {error && <p className="notice error" role="alert">{error}</p>}
                    <label>Username<input name="username" autoComplete="username" required/></label>
                    <label>Password<input name="password" type="password" autoComplete="current-password" required/></label>
                    <label className="check-row"><input type="checkbox" checked={trust} onChange={event => setTrust(event.target.checked)}/>Trust this browser for seven days</label>
                    {trust && <label>Device label<input name="device" placeholder="Station phone or admin laptop" required maxLength={100}/></label>}
                    <button className="primary-action" disabled={busy}>{busy ? 'Please wait…' : 'Log in'}</button>
                </form>
            </main>}
        <footer className="developer-credit">
            <span>Developed by <strong>Siegfrid Santiago</strong></span>
            <span className="developer-contact">
                <a href="mailto:siegfridsantiago@gmail.com">siegfridsantiago@gmail.com</a>
                <a href="https://github.com/Siegfrid5" target="_blank" rel="noopener noreferrer">GitHub</a>
            </span>
        </footer>
    </>;
}
