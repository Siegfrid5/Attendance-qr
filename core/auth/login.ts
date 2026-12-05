// Password work is outside the global lock. Final authority/bookkeeping/session/audit share one transaction.
import type { Database, SqlExecutor } from '../lib/db.ts';
import type { DovetailConfig, Role } from '../lib/validate.ts';
import type { Logger, AuditContext } from '../logging/logger.ts';
import type { SessionManager, IssuedSession } from '../session/session-manager.ts';
import type { RateLimiter } from '../rate-limits/limiter.ts';
import { hashPassword, verifyPassword, needsRehash, rehashVerifiedPassword } from './password.ts';
import{credentialGeneration,credentialBinding,matchesCredentialBinding}from'./it-credentials.ts';
import { ACCOUNT_LOCK } from '../session/session-manager.ts';
import { resolveLimits, validateConfig } from '../lib/validate.ts';
import { TOTP, Secret } from '../lib/totp.ts';
import { assertSessionSecret } from '../session/tokens.ts';
import { sameSecret, normalizeIp } from '../lib/security.ts';
import { AuthenticationError, RateLimitError, AdmissionError, InputValidationError, ConfigurationError } from '../errors/index.ts';
export interface ItCredentials {
    loginSecret: string;
    totpSecret: string;
    loginPath: string;
    generation?:string;
}
export interface LoginInput {
    username: string;
    password: string;
    secret?: string;
    totp?: string;
}
export interface LoginContext extends AuditContext {
    replaceToken?: string | null;
}
export interface PasswordWork {
    run<T>(operation: () => Promise<T>): Promise<T>;
    dummy(): Promise<string>;
}
export function createPasswordWork(config: DovetailConfig): PasswordWork {
    let active = 0, dummy: Promise<string> | undefined;
    return { async run(operation) {
            if (active >= config.http.maximumConcurrentHashes)
                throw new AdmissionError('Password capacity reached');
            active++;
            try {
                return await operation();
            }
            finally {
                active--;
            }
        }, dummy() { return dummy ??= hashPassword('x'.repeat(Math.max(config.roles.password.minimumLength, Math.min(32, config.roles.password.maximumBytes))), config.roles.password); } };
}
export function validateItCredentials(input: ItCredentials): ItCredentials {
    assertSessionSecret(input.loginSecret);credentialGeneration(input.generation);
    if (!new RegExp('^/[a-z0-9_-]{16,}(?:/[a-z0-9_-]+)*$').test(input.loginPath) || input.loginPath.startsWith('/api/') || input.loginPath.startsWith('/dovetail-storage'))
        throw new ConfigurationError('IT_LOGIN_PATH requires a dedicated non-obvious local path');
    if (!/^[A-Z2-7]{32,}$/.test(input.totpSecret) || Secret.fromBase32(input.totpSecret).bytes.length < 20)
        throw new ConfigurationError('IT_TOTP_SECRET must be a private base32 seed of at least 20 bytes');
    return input;
}
interface Candidate {
    uid: string;
    username: string;
    hash: string;
    role: Role;
    status: string;
    lockedUntil: Date | string | null;
    failedAttempts: number;
    lastTotpStep: string | null;
    credentialGeneration:string;credentialBinding:string|null;
}
const projection = 'uid,username,password_hash AS hash,role,status,locked_until AS "lockedUntil",failed_attempts AS "failedAttempts",last_totp_step::text AS "lastTotpStep",it_credential_generation::text AS "credentialGeneration",it_credential_binding AS "credentialBinding"';
export function createAuthenticationService({ database, config, logger, sessions, limiter, it, passwordWork = createPasswordWork(config), staffOnly = false }: {
    database: Database;
    config: DovetailConfig;
    logger: Logger;
    sessions: SessionManager;
    limiter: RateLimiter;
    it?: ItCredentials;
    passwordWork?: PasswordWork;
    staffOnly?: boolean;
}) {
    config = validateConfig(config);
    if (it) validateItCredentials(it);
    else if (config.overwatch.mode === 'local' || config.overwatch.duty === 'head') throw new ConfigurationError('IT credentials required for enabled head');
    const limits = resolveLimits(config.limits);const generation=credentialGeneration(it?.generation),binding=it ? credentialBinding(it) : Promise.resolve('');
    const allowedIps = config.http.itIpAllowlist.map(ip => {
        const normalized = normalizeIp(ip);
        if (!normalized)
            throw new ConfigurationError('Invalid IT allowlist IP');
        return normalized;
    });
    async function admit(scope: string, key: string, windowSeconds: number, maximum: number) {
        const decision = await limiter.check(scope, key, { windowSeconds, maximum });
        if (!decision.allowed)
            throw new RateLimitError(decision.retryAfter);
    }
    return { async login(input: LoginInput, channel: 'normal' | 'overwatch', context: LoginContext = {}): Promise<IssuedSession> {
            if (channel === 'overwatch' && !it || channel === 'normal' && config.overwatch.duty === 'head') throw new AuthenticationError();
            if (!input || typeof input.username !== 'string' || !input.username.trim() || input.username.length > 256 || typeof input.password !== 'string' || !input.password.isWellFormed() || new TextEncoder().encode(input.password).length > config.roles.password.maximumBytes || Object.keys(input).some(k => !['username', 'password', 'secret', 'totp'].includes(k)))
                throw new InputValidationError('Invalid login input');
            const rule = channel === 'normal' ? limits.requests.login : limits.requests.itLogin;
            await admit('login:' + channel + ':ip', normalizeIp(context.ip) ?? 'unknown', rule.windowSeconds, rule.ip);
            const factors = channel === 'normal' || !!it && sameSecret(it.loginSecret, input.secret) && (!allowedIps.length || allowedIps.includes(normalizeIp(context.ip) ?? ''));
            // Rejected independent gates must not spend the protected account's login capacity.
            if (!factors) {
                await logger.record({ kind: 'password_failure', action: 'login_failed', module: 'accounts', outcome: 'denied', ip: context.ip });
                throw new AuthenticationError();
            }
            const [{ normalized }] = await database.execute<{
                normalized: string;
            }>('SELECT lower($1::text) AS normalized', [input.username.trim()]);
            await admit('login:' + channel + ':account', normalized, rule.windowSeconds, rule.account);
            const candidate = (await database.execute<Candidate>('SELECT ' + projection + ' FROM accounts WHERE lower(username)=$1', [normalized]))[0];
            const allowedRole = (role: Role): boolean => channel === 'overwatch' ? role === 'IT' : staffOnly ? role === 'admin' || role === 'member' : role !== 'IT';
            const channelAllowed = !!candidate && allowedRole(candidate.role);
            const checked = await passwordWork.run(async () => {
                const valid = await verifyPassword(input.password, channelAllowed && factors ? candidate.hash : await passwordWork.dummy(), config.roles.password);
                return { valid: valid && channelAllowed && factors, rehash: valid && channelAllowed && factors && needsRehash(candidate.hash, config.roles.password) ? await rehashVerifiedPassword(input.password, config.roles.password) : null };
            });
            const result = await logger.transaction(async (tx) => {
                await tx.execute(ACCOUNT_LOCK);
                const fresh = candidate ? (await tx.execute<Candidate>('SELECT ' + projection + ' FROM accounts WHERE uid=$1 FOR UPDATE', [candidate.uid]))[0] : undefined;
                const [{ now }] = await tx.execute<{
                    now: Date | string;
                }>('SELECT clock_timestamp() AS now');
                const at = new Date(now);
                let otpStep: number | null = null;
                if (it && channel === 'overwatch' && fresh?.role === 'IT' && factors && /^[0-9]{6}$/.test(input.totp ?? '')) {
                    const totp = new TOTP({ issuer: 'Dovetail', label: 'IT', algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(it.totpSecret) });
                    const delta = totp.validate({ token: input.totp!, timestamp: at.getTime(), window: 1 });
                    if (delta !== null)
                        otpStep = Math.floor(at.getTime() / 30000) + delta;
                }
                const eligible = fresh && fresh.hash === candidate?.hash && fresh.status === 'active' && allowedRole(fresh.role);
                const currentCredentials=channel==='normal'||!!fresh&&matchesCredentialBinding(fresh.credentialGeneration,fresh.credentialBinding,generation,await binding);
                const locked = !!fresh?.lockedUntil && new Date(fresh.lockedUntil).getTime() > at.getTime();
                const valid = eligible && currentCredentials && !locked && checked.valid && (channel === 'normal' || otpStep !== null && (fresh.lastTotpStep === null || BigInt(otpStep) > BigInt(fresh.lastTotpStep)));
                if (!valid) {
                    // Normal-login probes must never change the protected IT seat's lockout state.
                    if (eligible && currentCredentials && !locked) {
                        const failures = (fresh.lockedUntil ? 0 : fresh.failedAttempts) + 1;
                        const lock = failures >= config.roles.lockout.failedAttempts;
                        await tx.execute('UPDATE accounts SET failed_attempts=$2,locked_until=$3 WHERE uid=$1', [fresh.uid, failures, lock ? new Date(at.getTime() + config.roles.lockout.durationSeconds * 1000).toISOString() : null]);
                        if (lock)
                            await tx.audit({ kind: 'authentication', actorRole: fresh.role, targetUid: fresh.uid, action: 'lockout_started', module: 'accounts', outcome: 'denied', ip: context.ip });
                    }
                    await tx.audit({ kind: 'password_failure', actorRole: channel === 'overwatch' && factors && fresh?.role === 'IT' ? 'IT' : undefined, targetUid: channelAllowed ? fresh?.uid : null, action: 'login_failed', module: 'accounts', outcome: 'denied', ip: context.ip });
                    return null;
                }
                const hash = checked.rehash ?? fresh.hash;
                await tx.execute('UPDATE accounts SET password_hash=$2,failed_attempts=0,locked_until=NULL,last_login_at=$3,last_totp_step=COALESCE($4::bigint,last_totp_step) WHERE uid=$1', [fresh.uid, hash, at.toISOString(), otpStep === null ? null : String(otpStep)]);
                if (checked.rehash)
                    await tx.audit({ kind: 'authentication', actorRole: fresh.role, actorUid: fresh.uid, targetUid: fresh.uid, action: 'password_rehashed', module: 'accounts', outcome: 'success', ip: context.ip });
                return sessions.issueAuthenticatedInTransaction(tx, { accountUid: fresh.uid, verifiedPasswordHash: hash, channel, replaceToken: context.replaceToken ?? undefined, context });
            });
            if (!result)
                throw new AuthenticationError();
            return result;
        } };
}
export type AuthenticationService = ReturnType<typeof createAuthenticationService>;
