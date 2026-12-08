import { z } from '../../../core/lib/validate.ts';
import type { SqlExecutor } from '../../../core/lib/db.ts';
import type { PolicyActor } from '../../../core/rbac/policy-engine.ts';
import { AuthorizationError, InputValidationError, RateLimitError, SessionError } from '../../../core/errors/index.ts';
import { ACCOUNT_LOCK, rememberedPasswordBinding } from '../../../core/session/session-manager.ts';
import { csrfKey, csrfToken, newSessionToken, sessionDigest } from '../../../core/session/tokens.ts';
import { cookieHeader } from '../../../core/session/cookies.ts';
import type { createHttpApp } from '../../../core/lib/http.ts';
import type { Runtime, ServerContext, ServerEnv } from '../../../server/runtime.ts';
import { credentials, send, services } from '../../../server/runtime.ts';
import { assertOrigin, singleCookie } from '../../../server/middleware/security.ts';
import { PAGE_SIZE } from '../client/contracts.ts';
import type { Change, DeltaPage, DeviceStatus, OfflineGrant, Preparation } from '../client/contracts.ts';
import { name, revision } from './validation.ts';
import { audit, authorizeFeeding, parse, program, programDetails } from './access.ts';
import type { FeedingRequest } from './access.ts';

const REMEMBER_SECONDS = 7 * 24 * 60 * 60;
interface Device { id: string; label: string; revoked: boolean }
export interface Assignment { id: string; deviceId: string; officerUid: string; active: boolean; revoked: boolean; label: string; officer: string }

function cookieName(runtime: Runtime, purpose: 'device' | 'remember'): string {
    return (runtime.config.session.cookie.secure ? '__Host-' : '') + 'feeding_' + purpose;
}
function setCookie(c: ServerContext, runtime: Runtime, purpose: 'device' | 'remember', value: string, seconds: number): void {
    c.header('set-cookie', cookieName(runtime, purpose) + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds
        + (runtime.config.session.cookie.secure ? '; Secure' : ''), { append: true });
}
async function cookieHash(c: ServerContext, runtime: Runtime, purpose: 'device' | 'remember'): Promise<string | null> {
    const token = singleCookie(c.req.raw, cookieName(runtime, purpose));
    return token ? sessionDigest(token) : null;
}
export const browserHash = (c: ServerContext, runtime: Runtime): Promise<string | null> => cookieHash(c, runtime, 'device');

async function readDevice(tx: SqlExecutor, hash: string | null, lock: 'share' | 'update' = 'share'): Promise<Device | undefined> {
    if (!hash) return;
    const [device] = await tx.execute<Device>('SELECT id,label,revoked_at IS NOT NULL AS revoked FROM feeding_devices WHERE token_hash=$1 FOR ' + lock.toUpperCase(), [hash]);
    return device;
}
async function bindSession(tx: SqlExecutor, sessionId: string, deviceId: string, renewed = false): Promise<void> {
    await tx.execute('INSERT INTO feeding_device_sessions(session_id,device_id,renewed) VALUES($1,$2,$3) ON CONFLICT(session_id) DO NOTHING', [sessionId, deviceId, renewed]);
    const [row] = await tx.execute<{ device_id: string }>('SELECT device_id FROM feeding_device_sessions WHERE session_id=$1', [sessionId]);
    if (row?.device_id !== deviceId) throw new AuthorizationError('DENY_HIERARCHY');
}

export async function deviceEnrollment(c: ServerContext, request: FeedingRequest, input: unknown): Promise<{ label: string; deviceId: string }> {
    const { label, remember } = parse(z.strictObject({ label: name, remember: z.boolean() }), input);
    const { runtime, logger, context } = request;
    const browser = await browserHash(c, runtime);
    const enrolled = await logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create');
        const deviceToken = newSessionToken();
        let device = await readDevice(tx, browser, 'update');
        if (device?.revoked) throw new AuthorizationError('DENY_HIERARCHY');
        const created = !device;
        if (!device) {
            device = { id: crypto.randomUUID(), label, revoked: false };
            await tx.execute('INSERT INTO feeding_devices(id,token_hash,label) VALUES($1,$2,$3)', [device.id, await sessionDigest(deviceToken), label]);
            await audit(tx, request, actor, 'device_enrolled', device.id);
        }
        await bindSession(tx, context.sessionId!, device.id);
        let rememberToken: string | undefined, rememberAge = 0;
        if (remember) {
            const [row] = await tx.execute<{ hash: string; renewed: boolean; fresh: boolean; expires: string; age: number }>(
                'SELECT a.password_hash AS hash,d.renewed,s.created_at > clock_timestamp()-interval \'5 minutes\' AS fresh, (s.created_at+make_interval(secs => $2))::text AS expires, floor(extract(epoch FROM s.created_at+make_interval(secs => $2)-clock_timestamp()))::integer AS age FROM accounts a JOIN sessions s ON s.account_uid=a.uid JOIN feeding_device_sessions d ON d.session_id=s.id WHERE s.id=$1',
                [context.sessionId, REMEMBER_SECONDS]);
            if (!row?.fresh || row.renewed) throw new InputValidationError('Sign in with your password before trusting this browser');
            rememberToken = newSessionToken();
            rememberAge = row.age;
            await tx.execute(
                'INSERT INTO feeding_remembered(device_id,actor_uid,token_hash,password_binding,expires_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(device_id) DO UPDATE SET actor_uid=excluded.actor_uid,token_hash=excluded.token_hash,password_binding=excluded.password_binding,expires_at=excluded.expires_at',
                [device.id, actor.uid, await sessionDigest(rememberToken), await rememberedPasswordBinding(row.hash), row.expires]);
            await audit(tx, request, actor, 'device_trusted', device.id);
        }
        return { device, created, deviceToken, rememberToken, rememberAge };
    });
    if (enrolled.created) setCookie(c, runtime, 'device', enrolled.deviceToken, 365 * 24 * 60 * 60);
    if (enrolled.rememberToken) setCookie(c, runtime, 'remember', enrolled.rememberToken, enrolled.rememberAge);
    return { label: enrolled.device.label, deviceId: enrolled.device.id };
}

export async function assignmentById(tx: SqlExecutor, programId: string, assignmentId: string): Promise<Assignment | undefined> {
    const [row] = await tx.execute<Assignment>(
        'SELECT d.id AS "deviceId",d.label,d.revoked_at IS NOT NULL AS revoked,da.id,o.active AND a.status=\'active\' AND a.role=\'member\' AS active,o.officer_uid AS "officerUid",a.username AS officer FROM feeding_assignments da JOIN feeding_devices d ON d.id=da.device_id JOIN feeding_officers o ON o.id=da.officer_id JOIN accounts a ON a.uid=o.officer_uid WHERE da.program_id=$1 AND da.id=$2 FOR SHARE OF d,o',
        [programId, assignmentId]);
    return row;
}

export async function authorizedAssignment(tx: SqlExecutor, request: FeedingRequest, actor: PolicyActor, programId: string, hash: string | null): Promise<Assignment> {
    if (actor.role !== 'member') throw new AuthorizationError('DENY_HIERARCHY');
    const device = await readDevice(tx, hash);
    if (!device || device.revoked) throw new AuthorizationError('DENY_HIERARCHY');
    const [row] = await tx.execute<{ id: string }>(
        'SELECT da.id FROM feeding_assignments da JOIN feeding_officers o ON o.id=da.officer_id WHERE da.program_id=$1 AND da.device_id=$2 AND o.officer_uid=$3 AND o.active',
        [programId, device.id, actor.uid]);
    const assignment = row && await assignmentById(tx, programId, row.id);
    if (!assignment?.active || assignment.revoked) throw new AuthorizationError('DENY_HIERARCHY');
    const [binding] = await tx.execute<{ device_id: string }>('SELECT device_id FROM feeding_device_sessions WHERE session_id=$1', [request.context.sessionId]);
    if (binding && binding.device_id !== device.id) throw new AuthorizationError('DENY_HIERARCHY');
    return assignment;
}

export async function prepare(request: FeedingRequest, programId: string, hash: string | null): Promise<Preparation> {
    const { logger, runtime, context } = request;
    const data = await logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create', 'member');
        const device = await readDevice(tx, hash);
        if (!device || device.revoked) throw new AuthorizationError('DENY_HIERARCHY');
        const [officer] = await tx.execute<{ id: string }>('SELECT id FROM feeding_officers WHERE program_id=$1 AND officer_uid=$2 AND active FOR SHARE', [programId, actor.uid]);
        if (!officer) throw new AuthorizationError('DENY_HIERARCHY');
        const details = await program(tx, programId, true);
        const { revision: checkpoint, expiresAt } = details;
        const [clock] = await tx.execute<{ serverTime: string; installationId: string }>(
            'SELECT clock_timestamp()::text AS "serverTime",installation_id AS "installationId" FROM overwatch_policy WHERE singleton=1');
        const serverTime = new Date(clock.serverTime).toISOString();
        if (details.endedAt || Date.parse(expiresAt) <= Date.parse(serverTime)) throw new InputValidationError('This program has ended. You can still sync earlier work.');
        await bindSession(tx, context.sessionId!, device.id);
        const [assignment] = await tx.execute<{ id: string }>(
            'INSERT INTO feeding_assignments(id,program_id,officer_id,device_id) VALUES($1,$2,$3,$4) ON CONFLICT(officer_id,device_id) DO UPDATE SET last_contact=clock_timestamp() RETURNING id',
            [crypto.randomUUID(), programId, officer.id, device.id]);
        const scope: OfflineGrant = {
            version: 1, installationId: clock.installationId, officerUid: actor.uid, programId, deviceId: device.id, assignmentId: assignment.id,
            issuedAt: Date.parse(serverTime), expiresAt: Date.parse(expiresAt), actions: ['history', 'scan', 'handover'],
        };
        await audit(tx, request, actor, 'device_prepared', device.id);
        return { program: programDetails(details), serverTime, checkpoint, scope, deviceLabel: device.label };
    });
    const keys = runtime.feeding!;
    return { ...data, grant: await keys.sign(data.scope), signingKey: keys.signingKey, queueKey: keys.queueKey };
}

export async function changes(request: FeedingRequest, programId: string, hash: string | null, cursor: unknown, cap: unknown): Promise<DeltaPage> {
    const after = parse(revision, cursor);
    const ceiling = cap === undefined ? undefined : parse(revision, cap);
    return request.runtime.database.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'view', 'member');
        await authorizedAssignment(tx, request, actor, programId, hash);
        const details = await program(tx, programId);
        const current = details.revision;
        const through = ceiling ?? current;
        if (BigInt(through) > BigInt(current) || BigInt(after) > BigInt(through))
            throw new InputValidationError('History checkpoint is unavailable. Prepare this phone again to refresh.');
        const rows = await tx.execute<{ revision: string; payload: Change }>(
            'SELECT revision::text,payload FROM feeding_changes WHERE program_id=$1 AND revision>$2 AND revision<=$3 ORDER BY feeding_changes.revision LIMIT $4',
            [programId, after, through, PAGE_SIZE]);
        const next = rows.at(-1)?.revision ?? after;
        return { program: programDetails(details), changes: rows.map(row => row.payload), next, through, complete: next === through };
    });
}

export async function reportStatus(request: FeedingRequest, programId: string, hash: string | null, input: unknown): Promise<{ reported: true }> {
    const { pending } = parse(z.strictObject({ pending: z.number().int().min(0).max(1_000_000) }), input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create', 'member');
        const assignment = await authorizedAssignment(tx, request, actor, programId, hash);
        await bindSession(tx, request.context.sessionId!, assignment.deviceId);
        await tx.execute('UPDATE feeding_assignments SET last_contact=clock_timestamp(),pending=$2,reported_at=clock_timestamp() WHERE id=$1', [assignment.id, pending]);
        await audit(tx, request, actor, 'device_status_reported', assignment.deviceId);
        return { reported: true };
    });
}

export async function deviceStatuses(request: FeedingRequest, programId: string): Promise<DeviceStatus[]> {
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        return tx.execute<DeviceStatus>(
            'SELECT d.id AS "deviceId",d.label,a.username AS staff,da.last_contact AS "lastContact",da.reported_at AS "reportedAt",da.pending,d.revoked_at IS NOT NULL AS revoked FROM feeding_assignments da JOIN feeding_devices d ON d.id=da.device_id JOIN feeding_officers o ON o.id=da.officer_id JOIN accounts a ON a.uid=o.officer_uid WHERE da.program_id=$1'
            + ' UNION ALL SELECT d.id,d.label,a.username,coalesce((SELECT max(s.last_seen_at) FROM feeding_device_sessions b JOIN sessions s ON s.id=b.session_id WHERE b.device_id=d.id AND s.account_uid=a.uid), r.expires_at-interval \'7 days\'),NULL,NULL,false FROM feeding_remembered r JOIN feeding_devices d ON d.id=r.device_id JOIN accounts a ON a.uid=r.actor_uid WHERE d.revoked_at IS NULL AND a.role=\'admin\' AND r.expires_at>clock_timestamp()'
            + ' ORDER BY "lastContact" DESC,"deviceId"', [programId]);
    });
}

export async function revokeDevice(request: FeedingRequest, programId: string, deviceId: string): Promise<{ revoked: true }> {
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'update', 'admin');
        const [revoked] = await tx.execute(
            'UPDATE feeding_devices d SET revoked_at=clock_timestamp() WHERE d.id=$1 AND d.revoked_at IS NULL AND (EXISTS(SELECT 1 FROM feeding_assignments da WHERE da.program_id=$2 AND da.device_id=d.id) OR EXISTS(SELECT 1 FROM feeding_remembered r JOIN accounts a ON a.uid=r.actor_uid WHERE a.role=\'admin\' AND r.device_id=d.id)) RETURNING id',
            [deviceId, programId]);
        if (revoked) {
            await tx.execute('DELETE FROM feeding_remembered WHERE device_id=$1', [deviceId]);
            await tx.execute('UPDATE sessions SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL AND id IN (SELECT session_id FROM feeding_device_sessions WHERE device_id=$1)', [deviceId]);
            await audit(tx, request, actor, 'device_revoked', deviceId);
        }
        return { revoked: true };
    });
}

export async function forgetRemembered(c: ServerContext, runtime: Runtime, allFor?: string): Promise<void> {
    const token = await cookieHash(c, runtime, 'remember');
    if (token || allFor) await services(c).logger.transaction(async tx => {
        const deleted = await tx.execute<{ device_id: string; actor_uid: string }>(
            'DELETE FROM feeding_remembered WHERE token_hash=$1 OR actor_uid=$2 RETURNING device_id,actor_uid', [token, allFor ?? null]);
        for (const row of deleted) await tx.audit({ kind: 'authentication', module: 'feeding', action: 'device_trust_cleared', actorUid: row.actor_uid, targetUid: row.device_id, ip: services(c).ip, outcome: 'success' });
    });
    setCookie(c, runtime, 'remember', '', 0);
}

export function registerFeedingAuth(app: InstanceType<typeof createHttpApp<ServerEnv>>, runtime: Runtime): void {
    async function challenge(c: ServerContext): Promise<void> {
        assertOrigin(c.req.raw, runtime.origin);
        await runtime.preAuth.verify(c.req.raw);
        c.header('set-cookie', runtime.preAuth.clear(), { append: true });
    }
    app.post('/api/auth/feeding/renew', async c => {
        await challenge(c);
        const { logger, sessions, ip } = services(c);
        const admission = await runtime.limiter.check('feeding:renew', ip ?? 'unknown', { windowSeconds: 60, maximum: 30 });
        if (!admission.allowed) throw new RateLimitError(admission.retryAfter);
        const hash = await browserHash(c, runtime), token = await cookieHash(c, runtime, 'remember');
        if (!hash || !token) throw new SessionError('Trusted browser required');
        const renewed = await logger.transaction(async tx => {
            await tx.execute(ACCOUNT_LOCK);
            const device = await readDevice(tx, hash, 'update');
            if (!device || device.revoked) throw new SessionError('Trusted browser unavailable');
            const [row] = await tx.execute<{ actor_uid: string; password_binding: string }>(
                'SELECT actor_uid,password_binding FROM feeding_remembered WHERE device_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR UPDATE', [device.id, token]);
            if (!row) throw new SessionError('Trusted browser unavailable');
            const session = await sessions.issueRememberedInTransaction(tx, {
                accountUid: row.actor_uid, passwordBinding: row.password_binding, replaceToken: credentials(c, runtime) ?? undefined, context: { ip },
            });
            await bindSession(tx, session.session.id, device.id, true);
            return session;
        });
        c.header('set-cookie', cookieHeader(renewed.token, renewed.session, runtime.config.session, { mode: runtime.mode, origin: runtime.origin }), { append: true });
        return send(c, { actor: renewed.actor, csrfToken: await csrfToken(await csrfKey(runtime.sessionSecret), renewed.session.id) });
    });
    app.post('/api/auth/feeding/forget', async c => {
        await challenge(c);
        await forgetRemembered(c, runtime);
        await services(c).sessions.revoke(credentials(c, runtime), { ip: services(c).ip });
        c.header('set-cookie', cookieHeader(null, null, runtime.config.session, { mode: runtime.mode, origin: runtime.origin }), { append: true });
        return send(c, { loggedOut: true });
    });
}
