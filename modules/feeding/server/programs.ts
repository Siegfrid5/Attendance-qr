import { createHash } from 'node:crypto';
import { z } from '../../../core/lib/validate.ts';
import type { SqlExecutor } from '../../../core/lib/db.ts';
import { AccountConflictError, InputValidationError, PostNotFoundError } from '../../../core/errors/index.ts';
import { id, name, publicId, serviceDate } from './validation.ts';
import { programDate } from '../client/contracts.ts';
import type { Label, Meal, Participant, Program, SetupStatus } from '../client/contracts.ts';
import { audit, authorizeFeeding, change, parse, program, programDetails, programs } from './access.ts';
import type { FeedingRequest } from './access.ts';

const programInput = z.strictObject({ name, timezone: z.string().trim().min(1).max(100), startsOn: serviceDate, endsOn: serviceDate });
const registration = z.union([
    z.strictObject({ requestId: id, name }),
    z.strictObject({ requestId: id, existingPublicId: publicId }),
]);
export const accountUsername = z.string().trim().min(1).max(256);

export function digest(input: unknown): string {
    return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export async function listPrograms(request: FeedingRequest): Promise<Program[]> {
    return request.runtime.database.transaction(async tx => programs(tx, await authorizeFeeding(tx, request, 'view')));
}

export async function setupStatus(request: FeedingRequest, programId: string): Promise<SetupStatus> {
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        await program(tx, programId);
        const [status] = await tx.execute<SetupStatus>(`SELECT
            (SELECT count(*)::float8 FROM feeding_meals WHERE program_id=$1) AS rounds,
            m.name AS "firstRound", m.service_date::text AS "firstDate",
            (SELECT count(*)::float8 FROM feeding_officers o JOIN accounts a ON a.uid=o.officer_uid
                WHERE o.program_id=$1 AND o.active AND a.role='member' AND a.status='active') AS officers,
            (SELECT count(*)::float8 FROM feeding_enrollments WHERE program_id=$1) AS participants,
            EXISTS(SELECT 1 FROM logs WHERE module='feeding' AND action='labels_exported' AND target_uid=$1) AS "labelsExported",
            EXISTS(SELECT 1 FROM logs WHERE module='feeding' AND action='labels_downloaded' AND target_uid=$1) AS "labelsDownloaded",
            (SELECT count(*)::float8 FROM feeding_foods WHERE program_id=$1 AND active) AS foods
            FROM (VALUES (1)) AS source(dummy)
            LEFT JOIN LATERAL (SELECT name, service_date FROM feeding_meals WHERE program_id=$1 ORDER BY service_date,name,id LIMIT 1) m ON true`, [programId]);
        return status;
    });
}

export async function createProgram(request: FeedingRequest, input: unknown): Promise<Program> {
    const data = parse(programInput, input);
    if (data.startsOn > data.endsOn || data.startsOn < '1900-01-01') throw new InputValidationError('Choose a valid date range');
    try { new Intl.DateTimeFormat('en', { timeZone: data.timezone }); }
    catch { throw new InputValidationError('Enter an IANA timezone such as Asia/Manila'); }
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create', 'admin');
        const [zone] = await tx.execute('SELECT name FROM pg_timezone_names WHERE name=$1', [data.timezone]);
        if (!zone) throw new InputValidationError('Enter an IANA timezone such as Asia/Manila');
        const row = { id: crypto.randomUUID(), ...data, endedAt: null };
        await tx.execute('INSERT INTO feeding_programs(id,name,timezone,starts_on,ends_on) VALUES($1,$2,$3,$4,$5)', [row.id, row.name, row.timezone, row.startsOn, row.endsOn]);
        await audit(tx, request, actor, 'program_created', row.id);
        return row;
    });
}

export async function endProgram(request: FeedingRequest, programId: string): Promise<Program> {
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'update', 'admin');
        const current = programDetails(await program(tx, programId, true));
        if (current.endedAt) return current;
        const [{ cutoff }] = await tx.execute<{ cutoff: Date }>("SELECT date_trunc('milliseconds', clock_timestamp()) AS cutoff");
        const endsOn = programDate(cutoff, current.timezone);
        if (endsOn < current.startsOn || endsOn > current.endsOn) throw new AccountConflictError('Only ongoing programs can be ended');
        const endedAt = cutoff.toISOString();
        await tx.execute('UPDATE feeding_programs SET ends_on=$2,ended_at=$3 WHERE id=$1', [programId, endsOn, endedAt]);
        await audit(tx, request, actor, 'program_ended', programId);
        return { ...current, endsOn, endedAt };
    });
}

export async function createMeal(request: FeedingRequest, programId: string, input: unknown): Promise<Meal> {
    const data = parse(z.strictObject({ name, serviceDate }), input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create', 'admin');
        const details = await program(tx, programId, true);
        if (data.serviceDate < details.startsOn || data.serviceDate > details.endsOn)
            throw new InputValidationError('Choose a meal date within this program');
        const row = { id: crypto.randomUUID(), ...data };
        const [inserted] = await tx.execute('INSERT INTO feeding_meals(id,program_id,service_date,name) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
            [row.id, programId, row.serviceDate, row.name]);
        if (!inserted) throw new AccountConflictError('This round is already scheduled for that service date');
        await change(tx, programId, { kind: 'meal', row });
        await audit(tx, request, actor, 'meal_scheduled', row.id);
        return row;
    });
}

export async function listMeals(request: FeedingRequest, programId: string): Promise<Meal[]> {
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        return tx.execute<Meal>('SELECT id,service_date::text AS "serviceDate",name FROM feeding_meals WHERE program_id=$1 ORDER BY service_date,name,id', [programId]);
    });
}

async function officerUid(tx: SqlExecutor, username: string, active = true): Promise<string> {
    const [officer] = await tx.execute<{ uid: string }>(
        'SELECT uid FROM accounts WHERE lower(username)=lower($1) AND role=\'member\' AND (NOT $2 OR status=\'active\') FOR SHARE', [username, active]);
    if (!officer) throw new PostNotFoundError('Officer not found');
    return officer.uid;
}

export async function assignOfficer(request: FeedingRequest, programId: string, input: unknown): Promise<{ username: string; active: boolean }> {
    const { username, active } = parse(z.strictObject({ username: accountUsername, active: z.boolean() }), input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'update', 'admin');
        const uid = await officerUid(tx, username, active);
        await program(tx, programId);
        const [assignment] = await tx.execute<{ id: string }>(
            'INSERT INTO feeding_officers(id,program_id,officer_uid,active) VALUES($1,$2,$3,$4) ON CONFLICT(program_id,officer_uid) DO UPDATE SET active=excluded.active RETURNING id',
            [crypto.randomUUID(), programId, uid, active]);
        await audit(tx, request, actor, active ? 'officer_assigned' : 'officer_unassigned', assignment.id);
        return { username, active };
    });
}

export async function listOfficers(request: FeedingRequest, programId: string): Promise<{ username: string; active: boolean }[]> {
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        return tx.execute("SELECT a.username,o.active AND a.status='active' AND a.role='member' AS active FROM feeding_officers o JOIN accounts a ON a.uid=o.officer_uid WHERE o.program_id=$1 ORDER BY a.username", [programId]);
    });
}

export async function officerToSuspend(request: FeedingRequest, input: unknown): Promise<string> {
    const { username } = parse(z.strictObject({ username: accountUsername }), input);
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'update', 'admin');
        return officerUid(tx, username, false);
    });
}

const labelColumns = 'e.id AS "enrollmentId",p.public_id AS "publicId",p.name,p.qr_payload AS "qrPayload"';
export async function registerParticipant(request: FeedingRequest, programId: string, input: unknown): Promise<Label> {
    const data = parse(registration, input);
    const requestHash = digest(data);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create', 'admin');
        await program(tx, programId, true);
        const [existing] = await tx.execute<Label & { request_hash: string }>(
            'SELECT '+labelColumns+',e.request_hash FROM feeding_enrollments e JOIN feeding_participants p ON p.id=e.participant_id WHERE e.program_id=$1 AND e.request_id=$2',
            [programId, data.requestId]);
        if (existing) {
            const { request_hash, ...row } = existing;
            if (request_hash !== requestHash) throw new AccountConflictError('This registration request was already used with different details');
            return row;
        }
        let participant: Omit<Label, 'enrollmentId'> & { id: string };
        if ('name' in data) {
            const [counter] = await tx.execute<{ value: string }>("SELECT nextval('feeding_public_ids')::text AS value");
            const printedId = 'FP-' + counter.value.padStart(4, '0');
            participant = { id: crypto.randomUUID(), name: data.name, publicId: printedId, qrPayload: 'Feeding Program / ' + printedId + ' / ' + data.name };
            await tx.execute('INSERT INTO feeding_participants(id,public_id,name,qr_payload) VALUES($1,$2,$3,$4)',
                [participant.id, participant.publicId, participant.name, participant.qrPayload]);
        } else {
            const [row] = await tx.execute<typeof participant>('SELECT id,public_id AS "publicId",name,qr_payload AS "qrPayload" FROM feeding_participants WHERE public_id=$1', [data.existingPublicId]);
            if (!row) throw new PostNotFoundError('Participant not found');
            participant = row;
        }
        const enrollmentId = crypto.randomUUID();
        const [inserted] = await tx.execute('INSERT INTO feeding_enrollments(id,program_id,participant_id,request_id,request_hash) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',
            [enrollmentId, programId, participant.id, data.requestId, requestHash]);
        if (!inserted) throw new AccountConflictError('This participant is already registered in this program');
        const row = { enrollmentId, publicId: participant.publicId, name: participant.name };
        await change(tx, programId, { kind: 'participant', row });
        await audit(tx, request, actor, 'participant_registered', enrollmentId);
        return { ...row, qrPayload: participant.qrPayload };
    });
}

export async function listParticipants(request: FeedingRequest, programId: string): Promise<Participant[]> {
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        return tx.execute<Participant>(
            'SELECT e.id AS "enrollmentId",p.public_id AS "publicId",p.name FROM feeding_enrollments e JOIN feeding_participants p ON p.id=e.participant_id WHERE e.program_id=$1 ORDER BY p.name,p.public_id', [programId]);
    });
}

export async function labels(tx: SqlExecutor, programId: string, selected: string[]): Promise<Label[]> {
    const rows = await tx.execute<Label>(
        'SELECT '+labelColumns+' FROM feeding_enrollments e JOIN feeding_participants p ON p.id=e.participant_id WHERE e.program_id=$1 AND e.id=ANY($2::text[]) ORDER BY array_position($2::text[],e.id)',
        [programId, selected]);
    if (rows.length !== selected.length) throw new PostNotFoundError('Selected participant missing from the program');
    return rows;
}
