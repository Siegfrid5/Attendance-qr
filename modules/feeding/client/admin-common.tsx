import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { message } from '../../../client/src/api/client.ts';
import { FEEDING_API, programStatus } from './contracts.ts';
import type { Program } from './contracts.ts';

export const programApi = (program: Program): string => FEEDING_API + '/programs/' + program.id;
export const field = (form: FormData, key: string): string => String(form.get(key) ?? '').trim();

interface Task {
    busy: boolean; error: string; feedback: string;
    run: (operation: () => Promise<void>, success?: string) => Promise<void>;
    setError: (message: string) => void;
}

export function useTask(): Task {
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

export function Notices({ error, feedback }: { error: string; feedback: string }): ReactNode {
    return <>{error && <p className="notice error" role="alert">{error}</p>}{feedback && <p className="notice" role="status">{feedback}</p>}</>;
}

export function ProgramBadge({ program }: { program: Program }): ReactNode {
    const status = programStatus(program);
    return <span className={'pill ' + status.toLowerCase()}>{status}</span>;
}
