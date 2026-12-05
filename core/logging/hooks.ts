// Post-commit hooks are cooperative callbacks, not a security sandbox.
import type { StoredAuditEvent } from './logger.ts';
const defaultReport = (details: HookFailure): void => console.warn('[Logging] Post-commit hook failure', details);
export async function dispatchHooks(events: readonly HookEvent[], config: { hooks: HookEntry[]; hookTimeoutMs: number }, { report = defaultReport }: HookDispatchOptions = {}): Promise<void> {
  for (const event of events) {
    for (const [index, entry] of config.hooks.entries()) {
      const handler = typeof entry === 'function' ? entry : entry.handler;
      const timeoutMs = typeof entry === 'function' ? config.hookTimeoutMs : entry.timeoutMs ?? config.hookTimeoutMs;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.resolve().then(() => handler(event, { signal: controller.signal })),
          new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs); }),
        ]);
      } catch (error) {
        // Never expose hook error messages: handlers can accidentally include secrets.
        const details = { eventId: event.id, hookIndex: index, reason: controller.signal.aborted ? 'timeout' as const : 'failure' as const };
        const fallback = () => { try { defaultReport(details); } catch {} };
        try { Promise.resolve(report(details)).catch(fallback); } catch { fallback(); }
      } finally { clearTimeout(timer); }
    }
  }
}

export type HookEvent = Readonly<StoredAuditEvent>;
export type HookHandler = (event: HookEvent, context: { signal: AbortSignal }) => void | Promise<void>;
export type HookEntry = HookHandler | { handler: HookHandler; timeoutMs?: number };
export interface HookFailure { eventId: string; hookIndex: number; reason: 'timeout' | 'failure'; }
export interface HookDispatchOptions {
  report?: (details: HookFailure) => unknown;
}
