// Distinct server endpoints share a small accessible form.
import { useState } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { useAuth } from '../auth/context.tsx';
import { message, localPath } from '../api/client.ts';
import { ErrorNotice } from './common.tsx';
export function SignIn({ overwatch = false }: {
    overwatch?: boolean;
}) {
    const auth = useAuth(), navigate = useNavigate(), location = useLocation(), [username, setUsername] = useState(''), [password, setPassword] = useState(''), [secret, setSecret] = useState(''), [totp, setTotp] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    return <section className="sign-in"><p className="eyebrow">Dovetail / {overwatch ? 'Overwatch' : 'Account access'}</p><h1>{overwatch ? 'IT sign in' : 'Sign in'}</h1><p>{overwatch ? 'Password, separate IT secret and authenticator code are required.' : 'A guest session is not required to sign in.'}</p><ErrorNotice text={error}/><form onSubmit={async (e) => {
            e.preventDefault();
            setError('');
            setBusy(true);
            try {
                await auth.login({ username, password, ...(overwatch ? { secret, totp } : {}) }, overwatch ? location.pathname + '/session' : undefined);
                const next = new URLSearchParams(location.search).get('next');
                navigate(localPath(next) ? next : overwatch ? '/overwatch' : '/news');
            }
            catch (e) {
                setError(message(e));
            }
            finally {
                setBusy(false);
                setPassword('');
                setSecret('');
                setTotp('');
            }
        }}>
 <label>Username<input required autoComplete="username" value={username} onChange={e => setUsername(e.target.value)}/></label><label>Password<input type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)}/></label>
 {overwatch && <><label>IT secret<input type="password" required autoComplete="off" value={secret} onChange={e => setSecret(e.target.value)}/></label><label>Authenticator code<input type="password" inputMode="numeric" pattern="[0-9]{6}" required autoComplete="one-time-code" value={totp} onChange={e => setTotp(e.target.value)}/></label></>}<button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button></form></section>;
}
