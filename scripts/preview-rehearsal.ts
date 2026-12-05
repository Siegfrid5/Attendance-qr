// Reusable owner-only rehearsal. Importing this module performs no IO or provider work.
import { readFileSync, writeFileSync, renameSync, existsSync, lstatSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createPostgresAdapter } from '../adapters/database/postgres.adapter.ts';
import { createSupabaseStorage } from '../adapters/storage/supabase.adapter.ts';
import { ConfigurationError } from '../core/errors/index.ts';
import { validateItCredentials } from '../core/auth/login.ts';
import { credentialBinding } from '../core/auth/it-credentials.ts';
import { verifyPassword } from '../core/auth/password.ts';
import { Secret, TOTP } from '../core/lib/totp.ts';
import { sessionDigest } from '../core/session/tokens.ts';
import { loadPreviewReceipt, previewConfiguration, asPreviewOwner, storageApi, publicFingerprint, sourceFingerprint } from './preview-acceptance.ts';
import type { PreviewEnvironment, PreviewReceipt } from './preview-acceptance.ts';
import { cleanupFixtures, assertRoleControl } from './database-admin.ts';
import { assertPrivateSchema, assertPrivateDefaults, assertInventory } from './database-privileges.ts';
import { assertOwnerReady } from './owner-context.ts';
import { dovetailObjects } from './migrate.ts';
import { recoverIt } from './it-recovery.ts';
import defaults from '../dovetail.config.ts';
import type { Post, PostVersion } from '../core/posts/post.service.ts';
import type { PrivatePreview, RehearsalReceipt, RehearsalPhase, RehearsalOperation } from './preview-rehearsal-state.ts';
import { requireCondition, fingerprint, itAccount, privateCredentials, validatePreparation, readRecoveryState, reconcileRecovery, performRecovery, preservation, checkPreservation, cleanupRegisteredFiles, loginBudget } from './preview-rehearsal-state.ts';
import { VercelInspection, rehearsalCode } from './preview-rehearsal-http.ts';
import type { RehearsalHttpClient, HostingTarget } from './preview-rehearsal-http.ts';
export type { RehearsalReceipt, RehearsalPhase, RehearsalCheck, FileCleanupResult } from './preview-rehearsal-state.ts';
function readJson<T>(path: string): T { requireCondition(!lstatSync(path).isSymbolicLink(), 'Rehearsal files must not be symlinks'); return JSON.parse(readFileSync(path, 'utf8')) as T; }
export function saveRehearsalJson(path: string, value: unknown) { if (existsSync(path))
    requireCondition(!lstatSync(path).isSymbolicLink(), 'Rehearsal output must not be a symlink'); const temporary = path + '.' + randomBytes(8).toString('hex') + '.tmp'; writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); renameSync(temporary, path); }
export function validatePrivatePreview(value: PrivatePreview, receipt: PreviewReceipt) { requireCondition(value && typeof value.environment === 'object' && Array.isArray(value.accounts) && value.accounts.length === 4, 'Invalid private fixture record'); requireCondition(value.accounts.every(a => typeof a.username === 'string' && typeof a.password === 'string' && typeof a.uid === 'string') && value.accounts.map(a => a.role).sort().join(',') === ['IT', 'admin', 'member', 'view-only'].sort().join(','), 'Invalid private account inventory'); const account = itAccount(value); requireCondition(value.environment.DOVETAIL_DATABASE_SCHEMA === receipt.plan.schema && value.environment.SUPABASE_STORAGE_BUCKET === receipt.plan.bucket && value.environment.SUPABASE_URL === 'https://' + receipt.plan.project + '.supabase.co' && account.uid, 'Private fixture identity differs'); validateItCredentials(privateCredentials(value)); return value; }
export function validateRehearsalReceipt(value: RehearsalReceipt, fixture: PreviewReceipt) { requireCondition(value?.version === 1 && value.fixture === fixture.database.id && value.project === fixture.plan.project && value.schema === fixture.plan.schema && value.ownerOid === fixture.database.roles.find(r => r.name === fixture.plan.owner)?.oid && value.schemaOid === fixture.database.schemas[0]?.oid, 'Rehearsal receipt differs from its registered fixture'); requireCondition(Array.isArray(value.registeredFiles) && value.registeredFiles.length === 3 && new Set(value.registeredFiles).size === 3, 'Rehearsal requires exactly three registered file intents'); for (const target of ['bun', 'node'] as const) {
    const p = value.projects?.[target];
    requireCondition(p && /^prj_[A-Za-z0-9]+$/.test(p.id) && /^[a-z0-9][a-z0-9-]{0,99}$/.test(p.name) && p.origin === 'https://' + p.name + '.vercel.app', 'Invalid registered Vercel project');
} for (const phase of Object.values(value.phases)) {
    requireCondition(phase && ['rotate', 'transfer'].includes(phase.operation) && phase.from === (phase.operation === 'rotate' ? '1' : '2') && phase.to === String(BigInt(phase.from) + 1n) && ['prepared', 'cutover-pending', 'awaiting-redeployment', 'verified', 'failed'].includes(phase.state) && Array.isArray(phase.checks), 'Invalid rehearsal phase or generation');
} return value; }
export interface RehearsalOptions {
    operation?: RehearsalOperation;
    apply?: boolean;
    scope?: string;
    bunProject?: string;
    nodeProject?: string;
    uploads?: string[];
    bunDeployment?: string;
    nodeDeployment?: string;
}
async function open(env: PreviewEnvironment, path: string) {
    const fixture = loadPreviewReceipt(path), configuration = previewConfiguration(env);
    requireCondition(configuration.project === fixture.plan.project && fixture.status === 'ready', 'Rehearsal requires the registered ready throwaway fixture');
    const directory = dirname(resolve(path)), admin = createPostgresAdapter({ url: configuration.direct }), owner = asPreviewOwner(createPostgresAdapter({ url: configuration.direct, schema: fixture.plan.schema }), fixture.plan.owner, fixture.plan.schema);
    try {
        await cleanupFixtures(admin, fixture.database, configuration.direct);
        await assertOwnerReady(owner);
        await assertInventory(owner, fixture.plan.schema, dovetailObjects);
        await assertPrivateSchema(owner, fixture.plan.schema);
        await assertPrivateDefaults(owner);
    const [{rls}] = await owner.execute<{rls:number}>("SELECT count(*)::integer AS rls FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relkind='r' AND relname<>'_dovetail_migrations' AND relrowsecurity");
    requireCondition(rls===dovetailObjects.tables.filter(name=>name!=='_dovetail_migrations').length,'Registered application RLS inventory differs');
        for (const role of fixture.database.roles)
            await assertRoleControl(admin, role.name, fixture.database.target.administrator);
        requireCondition(await publicFingerprint(admin) === fixture.publicBefore, 'Hosted public fingerprint differs; stop before fixture mutation');
        const response = await storageApi(configuration)('bucket/' + fixture.plan.bucket);
        requireCondition(response.ok, 'Registered private bucket unavailable');
        const bucket = await response.json() as {
            public: boolean;
            created_at: string;
            file_size_limit: number;
        };
        requireCondition(bucket.public === false && bucket.created_at === fixture.bucketCreatedAt && Number(bucket.file_size_limit) === fixture.plan.maximumBytes, 'Bucket identity/privacy/ceiling differs');
        const current = validatePrivatePreview(readJson<PrivatePreview>(join(directory, 'private.json')), fixture);
        return { fixture, configuration, directory, admin, owner, current, async close() { await owner.close(); await admin.close(); } };
    }
    catch (error) {
        await owner.close();
        await admin.close();
        throw error;
    }
}
type Context = Awaited<ReturnType<typeof open>>;
function phasePath(c: Context, generation: string) { requireCondition(/^[123]$/.test(generation), 'Unsupported rehearsal generation'); return join(c.directory, 'generation-' + generation + '.private.json'); }
function material(c: Context, generation: string) { return validatePrivatePreview(readJson<PrivatePreview>(phasePath(c, generation)), c.fixture); }
function archive(c: Context, value: PrivatePreview) { const p = phasePath(c, privateCredentials(value).generation); if (existsSync(p))
    requireCondition(fingerprint(readJson(p)) === fingerprint(value), 'Existing private generation archive differs');
else
    writeFileSync(p, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
function journal(c: Context) { return validateRehearsalReceipt(readJson<RehearsalReceipt>(join(c.directory, 'rehearsal.json')), c.fixture); }
function persist(c: Context, j: RehearsalReceipt) { saveRehearsalJson(join(c.directory, 'rehearsal.json'), j); }
async function checked(c: Context, j: RehearsalReceipt, phase: RehearsalPhase, name: string, work: () => Promise<unknown>) { if (phase.checks.some(v => v.name === name && v.status === 'passed'))
    return; const start = performance.now(); try {
    await work();
    phase.checks.push({ name, status: 'passed', at: new Date().toISOString(), durationMs: Math.round(performance.now() - start) });
    persist(c, j);
}
catch {
    phase.checks.push({ name, status: 'failed', at: new Date().toISOString(), durationMs: Math.round(performance.now() - start) });
    phase.state = 'failed';
    persist(c, j);
    throw new ConfigurationError('Rehearsal check failed: ' + name + '; sensitive details withheld. Inspect evidence before another attempt.');
} }
function envNames(operation: RehearsalOperation) { return operation === 'rotate' ? ['IT_LOGIN_SECRET', 'IT_CREDENTIAL_GENERATION'] : ['IT_LOGIN_SECRET', 'IT_TOTP_SECRET', 'IT_CREDENTIAL_GENERATION']; }
function summary(c: Context, p: RehearsalPhase) { return { operation: p.operation, uid: itAccount(material(c, p.to)).uid, from: p.from, to: p.to, state: p.state, rotatesMfa: p.operation==='transfer', changes: envNames(p.operation), privateEnvironmentFile: join(c.directory, 'generation-' + p.to + '.vercel.env'), privateAccountFile: phasePath(c, p.to), checks: p.checks }; }
async function initialise(c: Context, options: RehearsalOptions) {
    if (existsSync(join(c.directory, 'rehearsal.json')))
        return journal(c);
    requireCondition(options.scope && options.bunProject && options.nodeProject && options.uploads?.length === 3 && new Set(options.uploads).size === 3, 'First prepare requires scope, bun/node project names and three explicit upload IDs');
    const api = new VercelInspection(options.scope), projects = {} as RehearsalReceipt['projects'];
    for (const [target, name] of [['bun', options.bunProject], ['node', options.nodeProject]] as const) {
        const p = api.project(name), origin = 'https://' + p.name + '.vercel.app';
        api.deployment(new URL(origin).hostname, p.id);
        projects[target] = { name: p.name, id: p.id, origin };
    }
    const files = await c.owner.execute<{
        id: string;
    }>('SELECT id FROM storage_objects ORDER BY id');
    requireCondition(files.length === 3 && files.every(f => options.uploads!.includes(f.id)), 'Explicit upload inventory differs from database');
    const result: RehearsalReceipt = { version: 1, fixture: c.fixture.database.id, project: c.fixture.plan.project, schema: c.fixture.plan.schema, ownerOid: c.fixture.database.roles.find(r => r.name === c.fixture.plan.owner)!.oid, schemaOid: c.fixture.database.schemas[0].oid, scope: options.scope, projects, registeredFiles: options.uploads, markerText: 'Dovetail handover rehearsal ' + randomBytes(16).toString('hex'), phases: {}, createdAt: new Date().toISOString(), fingerprint: sourceFingerprint() };
    persist(c, result);
    return result;
}
async function prepare(c: Context, options: RehearsalOptions) {
    const operation = options.operation;
    requireCondition(operation, 'prepare requires operation');
    const j = await initialise(c, options);
    if (j.phases[operation]) {
        requireCondition(j.phases[operation]!.state !== 'failed', 'Existing phase failed; inspect before preparing again');
        return summary(c, j.phases[operation]!);
    }
    const current = c.current, generation = privateCredentials(current).generation;
    validatePreparation(operation, generation, j.phases.rotate);
    const state = await readRecoveryState(c.owner);
    requireCondition(state.generation === generation && state.binding === await credentialBinding(privateCredentials(current)) && await verifyPassword(itAccount(current).password, state.hash), 'Private current credentials do not match the IT seat');
    archive(c, current);
    const nextGeneration = String(BigInt(generation) + 1n);
    let next: PrivatePreview;
    if (existsSync(phasePath(c, nextGeneration)))
        next = material(c, nextGeneration);
    else {
        next = structuredClone(current);
        next.environment.IT_LOGIN_SECRET = randomBytes(32).toString('base64url');
        next.environment.IT_CREDENTIAL_GENERATION = nextGeneration;
        if (operation === 'transfer') {
            next.environment.IT_TOTP_SECRET = Secret.fromHex(randomBytes(20).toString('hex')).base32;
            Object.assign(itAccount(next), { username: 'preview-it-' + randomBytes(6).toString('hex'), password: randomBytes(32).toString('base64url') });
        }
    }
    validatePrivatePreview(next, c.fixture);
    const seedCheck = new TOTP({secret:Secret.fromBase32(next.environment.IT_TOTP_SECRET),algorithm:'SHA1',digits:6,period:30}), timestamp=Date.now();
    requireCondition(seedCheck.validate({token:seedCheck.generate({timestamp}),timestamp,window:0})===0,'Replacement MFA material failed its offline round-trip');
    requireCondition(itAccount(next).uid === itAccount(current).uid && next.environment.IT_LOGIN_SECRET !== current.environment.IT_LOGIN_SECRET, 'Replacement must preserve UID and rotate the secret');
    for (const key of Object.keys(current.environment))
        if (!envNames(operation).includes(key))
            requireCondition(next.environment[key] === current.environment[key], 'Archived material changes an unrelated environment value');
    requireCondition(fingerprint(next.accounts.filter(a => a.role !== 'IT')) === fingerprint(current.accounts.filter(a => a.role !== 'IT')), 'Archived material changes ordinary accounts');
    if (operation === 'rotate')
        requireCondition(itAccount(next).username === itAccount(current).username && itAccount(next).password === itAccount(current).password, 'Secret rotation must preserve account credentials');
    else
        requireCondition(itAccount(next).username !== itAccount(current).username && itAccount(next).password !== itAccount(current).password && next.environment.IT_TOTP_SECRET !== current.environment.IT_TOTP_SECRET, 'Handover requires replacement account credentials and MFA');
    archive(c, next);
    const changed = envNames(operation).map(key => key + '=' + next.environment[key]).join('\n') + '\n', envPath = join(c.directory, 'generation-' + nextGeneration + '.vercel.env');
    if (existsSync(envPath))
        requireCondition(!lstatSync(envPath).isSymbolicLink() && readFileSync(envPath, 'utf8') === changed, 'Existing private environment file differs');
    else
        writeFileSync(envPath, changed, { flag: 'wx', mode: 0o600 });
    const api = new VercelInspection(j.scope), oldDeployments = {} as Record<HostingTarget, string>;
    for (const target of ['bun', 'node'] as const) {
        const d = api.inspect(target, j.projects[target]).deployment;
        api.selectedRuntime(target, d.id);
        oldDeployments[target] = d.id;
    }
    const phase: RehearsalPhase = { operation, from: generation, to: nextGeneration, state: 'prepared', beforeAudit: state.auditId, oldDeployments, newDeployments: {}, checks: [] };
    j.phases[operation] = phase;
    persist(c, j);
    return summary(c, phase);
}
async function ensureMarker(c: Context, j: RehearsalReceipt, client: RehearsalHttpClient) {
    if (j.markerUid)
        return;
    const revised = j.markerText + ' version 2', uid = itAccount(c.current).uid;
    const rows = await c.owner.execute<Post>(`SELECT uid,revision::text AS revision,data FROM posts WHERE creator_uid=$1 AND module='news' AND data_type='string' AND (data=$2::jsonb OR data=$3::jsonb)`, [uid, JSON.stringify(j.markerText), JSON.stringify(revised)]);
    requireCondition(rows.length <= 1, 'Duplicate preservation markers; inspect before continuing');
    let post = rows[0];
    if (!post)
        post = await client.data<Post>('/api/modules/news/posts', 'POST', { dataType: 'string', data: j.markerText, visibility: 'owner' }, 201);
    if (post.data === j.markerText)
        post = await client.data<Post>('/api/posts/' + post.uid, 'PATCH', { expectedRevision: post.revision, input: { dataType: 'string', data: revised, visibility: 'owner' } });
    requireCondition(post.data === revised && post.revision === '2', 'Preservation marker content/revision differs');
    j.markerUid = post.uid;
    persist(c, j);
    await preservation(c.owner, post.uid);
}
export async function activateRehearsalMaterial(database: import('../core/lib/db.ts').Database, phase: RehearsalPhase, current: PrivatePreview, next: PrivatePreview, path: string) { requireCondition(await reconcileRecovery(database, phase, current, next) === 'applied', 'Database cutover not confirmed'); saveRehearsalJson(path, next); }
async function adopt(c: Context, j: RehearsalReceipt, p: RehearsalPhase) { const previous = material(c, p.from), next = material(c, p.to); await activateRehearsalMaterial(c.owner, p, previous, next, join(c.directory, 'private.json')); p.state = 'awaiting-redeployment'; persist(c, j); }
async function staleChecks(c: Context, j: RehearsalReceipt, p: RehearsalPhase) { const api = new VercelInspection(j.scope), previous = material(c, p.from), next = material(c, p.to); for (const target of ['bun', 'node'] as const)
    await checked(c, j, p, 'stale-generation-' + target, async () => { const budget = await loginBudget(c.owner, 1); requireCondition(budget.allowed, 'Login allowance was consumed concurrently; inspect and wait before retrying'); const d = api.deployment(p.oldDeployments[target], j.projects[target].id), client = api.client(j.projects[target], 'https://' + d.url), before = await readRecoveryState(c.owner); const code = await rehearsalCode(c.owner, previous); requireCondition(await client.login(itAccount(next), previous, code) === 401, 'Stale generation unexpectedly accepted current account credentials'); const after = await readRecoveryState(c.owner); requireCondition(after.failures === before.failures, 'Stale generation incremented account lockout counters'); }); }
async function ordinaryChecks(c: Context, j: RehearsalReceipt, p: RehearsalPhase) { const api = new VercelInspection(j.scope), next = material(c, p.to), member = next.accounts.find(a => a.role === 'member')!; for (const target of ['bun', 'node'] as const)
    await checked(c, j, p, 'ordinary-access-' + target, async () => { const client = api.client(j.projects[target]); requireCondition(await client.login(member, next) === 200, 'Ordinary sign-in failed during IT cutover'); await client.data('/api/auth/session'); }); }
async function cutover(c: Context, options: RehearsalOptions) {
    const j = journal(c), p = j.phases[options.operation!];
    requireCondition(p && p.state !== 'failed', 'Prepare a valid operation before cutover');
    const previous = material(c, p.from), next = material(c, p.to), state = await reconcileRecovery(c.owner, p, previous, next);
    if (!options.apply) {
        if (state === 'applied')
            return { ...summary(c, p), databaseState: 'applied' };
        const preview = await recoverIt(c.owner, defaults, { operation: p.operation, uid: itAccount(previous).uid!, expectedGeneration: p.from, currentCredentials: privateCredentials(previous), replacementCredentials: privateCredentials(next), ...(p.operation === 'transfer' ? { username: itAccount(next).username, password: itAccount(next).password } : {}) });
        return { apply: false, ...summary(c, p), nextGeneration: preview.nextGeneration, rotatesMfa: preview.rotatesMfa };
    }
    if (state === 'applied') {
        if (p.state === 'verified')
            return summary(c, p);
        await adopt(c, j, p);
        const remaining = ['bun', 'node'].filter(t => !p.checks.some(v => v.name === 'stale-generation-' + t && v.status === 'passed')).length;
        if (remaining) {
            const budget = await loginBudget(c.owner, remaining);
            if (!budget.allowed)
                return { waitingUntil: budget.resumeAt, ...summary(c, p) };
            await staleChecks(c, j, p);
        }
        await ordinaryChecks(c, j, p);
        return summary(c, p);
    }
    requireCondition(p.state === 'prepared' || p.state === 'cutover-pending', 'Cutover phase state differs');
    const budget = await loginBudget(c.owner, 4);
    if (!budget.allowed)
        return { waitingUntil: budget.resumeAt, ...summary(c, p) };
    const api = new VercelInspection(j.scope), clients = {} as Record<HostingTarget, RehearsalHttpClient>;
    for (const target of ['bun', 'node'] as const) {
        const deployment = api.inspect(target, j.projects[target]).deployment;
        requireCondition(deployment.id === p.oldDeployments[target], 'Deployment changed after prepare; inspect before cutover');
        const client = api.client(j.projects[target]);
        requireCondition(await client.login(itAccount(previous), previous, await rehearsalCode(c.owner, previous)) === 200, 'Baseline IT login failed');
        clients[target] = client;
        const raw = client.cookies.get('__Host-dovetail_session');
        requireCondition(raw,'Baseline session cookie missing');
        p.baselineSessions ??= {} as Record<HostingTarget,string>;
        p.baselineSessions[target] = await sessionDigest(raw);
        await checked(c, j, p, 'baseline-session-' + target, async () => { await client.data('/api/auth/session'); });
    }
    await ensureMarker(c, j, clients.bun);
    p.baseline = await preservation(c.owner, j.markerUid!);
    p.state = 'cutover-pending';
    persist(c, j);
    await performRecovery(c.owner, p, previous, next);
    await adopt(c, j, p);
    for (const target of ['bun', 'node'] as const)
        await checked(c, j, p, 'revocation-' + target, async () => { const response = await clients[target].request('/api/auth/session'); requireCondition(response.status === 401, 'Cutover did not revoke the old deployed session'); });
    await checked(c, j, p, 'preservation-after-cutover', () => checkPreservation(c.owner, j.markerUid!, p.baseline!));
    await staleChecks(c, j, p);
    await ordinaryChecks(c, j, p);
    return summary(c, p);
}
async function verify(c: Context, options: RehearsalOptions) {
    const j = journal(c), p = j.phases[options.operation!];
    requireCondition(p && p.state !== 'failed', 'No valid prepared phase to verify');
    requireCondition(await reconcileRecovery(c.owner, p, material(c, p.from), material(c, p.to)) === 'applied', 'Apply the database cutover before activation verification');
    if (p.state === 'cutover-pending')
        await adopt(c, j, p);
    requireCondition(['awaiting-redeployment', 'verified'].includes(p.state), 'Phase is not awaiting deployment verification');
    for (const required of ['baseline-session-bun', 'baseline-session-node', 'revocation-bun', 'revocation-node', 'preservation-after-cutover', 'stale-generation-bun', 'stale-generation-node', 'ordinary-access-bun', 'ordinary-access-node'])
        requireCondition(p.checks.some(v => v.name === required && v.status === 'passed'), 'Cutover evidence incomplete: ' + required + '; do not manufacture a pass after interruption');
    const ids = { bun: options.bunDeployment, node: options.nodeDeployment };
    requireCondition(ids.bun && ids.node, 'verify requires both new deployment IDs');
    const api = new VercelInspection(j.scope), current = material(c, p.to), previous = material(c, p.from);
    for (const target of ['bun', 'node'] as const) {
        if (p.checks.some(v => v.name === 'activated-' + target && v.status === 'passed')) {
            requireCondition(p.newDeployments[target] === ids[target], 'Verified deployment ID changed');
            continue;
        }
        const budget = await loginBudget(c.owner, 3);
        if (!budget.allowed)
            return { waitingUntil: budget.resumeAt, ...summary(c, p) };
        await checked(c, j, p, 'activated-' + target, async () => {
            const d = api.inspect(target, j.projects[target], ids[target]).deployment;
            requireCondition(d.id !== p.oldDeployments[target], 'New generation must use a new deployment');
            api.selectedRuntime(target, d.id);
            p.newDeployments[target] = d.id;
            persist(c, j);
            const client = api.client(j.projects[target]);
            const code = await rehearsalCode(c.owner, current);
            requireCondition(await client.login(itAccount(current), current, code) === 200, 'Replacement IT authentication failed');
            const replay = api.client(j.projects[target]);
            requireCondition(await replay.login(itAccount(current), current, code) === 401, 'Accepted TOTP step was replayable');
            const retired = api.client(j.projects[target]), retiredMaterial = p.operation === 'rotate' ? previous : current, retiredAccount = p.operation === 'rotate' ? itAccount(current) : { ...itAccount(current), password: itAccount(previous).password };
            requireCondition(await retired.login(retiredAccount, retiredMaterial, await rehearsalCode(c.owner, retiredMaterial)) === 401, 'Retired IT factors were accepted');
            const versions = await client.data<PostVersion[]>('/api/posts/' + j.markerUid + '/versions');
            requireCondition(versions.length === 1, 'IT cannot read preserved version history');
            await client.browser();
            await checkPreservation(c.owner, j.markerUid!, p.baseline!);
        });
    }
    api.assertActivePair(j.projects,ids as Record<HostingTarget,string>);
    p.state = 'verified';
    persist(c, j);
    if (p.operation === 'transfer' && !j.markerPurged) {
        const client = api.client(j.projects.node);
        const budget = await loginBudget(c.owner, 1);
        if (!budget.allowed)
            return { waitingUntil: budget.resumeAt, ...summary(c, p), markerCleanupPending: true };
        requireCondition(await client.login(itAccount(current), current, await rehearsalCode(c.owner, current)) === 200, 'Final marker cleanup sign-in failed');
        const post = await client.data<Post>('/api/posts/' + j.markerUid);
        await client.data('/api/posts/' + j.markerUid, 'DELETE', { expectedRevision: post.revision });
        const preview = await client.data<{
            confirmation: string;
        }>('/api/overwatch/cleanup/preview', 'POST', { selection: { posts: [j.markerUid] } });
        await client.data('/api/overwatch/cleanup/confirm', 'POST', { confirmation: preview.confirmation });
        requireCondition((await c.owner.execute('SELECT uid FROM posts WHERE uid=$1', [j.markerUid])).length === 0, 'Preservation marker was not purged');
        j.markerPurged = true;
        persist(c, j);
    }
    return summary(c, p);
}
export async function runPreviewRehearsal(env: PreviewEnvironment, command: string, path: string, options: RehearsalOptions = {}) {
    const c = await open(env, path);
    try {
        if (command === 'prepare')
            return await prepare(c, options);
        if (command === 'status') {
            const j = existsSync(join(c.directory, 'rehearsal.json')) ? journal(c) : null;
            const state = await readRecoveryState(c.owner);
            return { project: c.fixture.plan.project, schema: c.fixture.plan.schema, generation: state.generation, uid: state.uid, publicUnchanged: true, ownerControl: true, phases: j ? Object.values(j.phases).map(p => summary(c, p)) : [], markerPurged: j?.markerPurged ?? false };
        }
        if (command === 'files') {
            const ids = existsSync(join(c.directory, 'rehearsal.json')) ? journal(c).registeredFiles : options.uploads;
            requireCondition(ids, 'files requires the three registered upload IDs on its first invocation');
            const storage = createSupabaseStorage({ url: c.configuration.url, secretKey: c.configuration.key, bucket: c.fixture.plan.bucket });
            const result = await cleanupRegisteredFiles(c.owner, storage, ids, options.apply);
            saveRehearsalJson(join(c.directory, 'rehearsal-files-' + (options.apply ? 'apply' : 'preview') + '.json'), { at: new Date().toISOString(), ...result });
            return result;
        }
        if (command === 'cutover')
            return await cutover(c, options);
        if (command === 'verify')
            return await verify(c, options);
        throw new ConfigurationError('Unknown rehearsal command');
    }
    finally {
        await c.close();
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const [command, path, ...args] = process.argv.slice(2);
        requireCondition(['status', 'files', 'prepare', 'cutover', 'verify'].includes(command) && path, 'Usage: preview:rehearsal status|files|prepare|cutover|verify RECEIPT [--operation=rotate|transfer] [--apply] [--scope=TEAM --bun-project=NAME --node-project=NAME --uploads=ID,ID,ID] [--bun-deployment=ID --node-deployment=ID]');
        const allowed = ['operation', 'scope', 'bun-project', 'node-project', 'uploads', 'bun-deployment', 'node-deployment'];
        requireCondition(args.every(a => a === '--apply' || allowed.some(k => a.startsWith('--' + k + '='))), 'Unknown rehearsal argument');
        const get = (name: string) => args.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3);
        const operation = get('operation');
        requireCondition(operation === undefined || operation === 'rotate' || operation === 'transfer', 'Invalid operation');
        requireCondition(!args.includes('--apply') || command === 'files' || command === 'cutover', '--apply is valid only for files/cutover');
        const result = await runPreviewRehearsal(process.env, command, path, { operation, apply: args.includes('--apply'), scope: get('scope'), bunProject: get('bun-project'), nodeProject: get('node-project'), uploads: get('uploads')?.split(','), bunDeployment: get('bun-deployment'), nodeDeployment: get('node-deployment') });
        console.log(JSON.stringify(result));
        if ('complete' in result && result.complete === false)
            process.exitCode = 1;
    }
    catch (error) {
        console.error(error instanceof ConfigurationError ? error.message : 'Rehearsal stopped; credentials and provider output withheld');
        process.exitCode = 1;
    }
}
