import { z } from '../../../core/lib/validate.ts';
import { AuthorizationError, InputValidationError, PostNotFoundError } from '../../../core/errors/index.ts';
import { signCapability, verifyCapability } from '../../../core/lib/capabilities.ts';
import type { SqlExecutor } from '../../../core/lib/db.ts';
import { EVENT_BATCH_SIZE, programDate } from '../client/contracts.ts';
import type { EventInput, LedgerPage, LogRow, OfflineGrant, RecoveryPreview, Review, SealedEvent, UploadOutcome } from '../client/contracts.ts';
import { id, name, quantity, sealedEvent, serviceDate } from './validation.ts';
import { audit, authorizeFeeding, change, parse, program } from './access.ts';
import type { FeedingRequest } from './access.ts';
import { assignmentById, authorizedAssignment } from './devices.ts';
import type { Assignment } from './devices.ts';
import { digest } from './programs.ts';

const batch = z.array(sealedEvent).min(1).max(EVENT_BATCH_SIZE);
const CLOCK_ALLOWANCE = 5 * 60_000;
const recoveryDomain = 'feeding:recovery:v1';
const reviewInput = z.discriminatedUnion('decision', [
    z.strictObject({ decision: z.literal('keep'), eventId: id, reason: name }),
    z.strictObject({ decision: z.literal('void'), eventId: id, reason: name }),
    z.strictObject({ decision: z.literal('quantity'), eventId: id, reason: name, quantity }),
]);

function held(id: string, reason: string): UploadOutcome { return { id, outcome: 'held', reason }; }
function retry(id: string, reason: string): UploadOutcome { return { id, outcome: 'retry', reason }; }

interface Opened { grant: OfflineGrant; event: EventInput }
async function openEvent(request: FeedingRequest, item: SealedEvent): Promise<Opened | null> {
    try {
        const result = await request.runtime.feeding!.open(item.ciphertext);
        return result.event.id === item.id ? result : null;
    } catch { return null; }
}

async function recoveryAssignment(tx: SqlExecutor, programId: string, grant: OfflineGrant, hash: string | null): Promise<Assignment> {
    const assignment = await assignmentById(tx, programId, grant.assignmentId);
    const [device] = await tx.execute<{ id: string }>('SELECT id FROM feeding_devices WHERE token_hash=$1', [hash]);
    if (!assignment || assignment.deviceId !== device?.id || assignment.officerUid !== grant.officerUid)
        throw new AuthorizationError('DENY_HIERARCHY');
    return assignment;
}

async function receive(request: FeedingRequest, programId: string, hash: string | null, { grant, event }: Opened, recoveryReason?: string): Promise<UploadOutcome> {
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, recoveryReason ? 'update' : 'create', recoveryReason ? 'admin' : 'member');
        const assignment = recoveryReason
            ? await recoveryAssignment(tx, programId, grant, hash)
            : await authorizedAssignment(tx, request, actor, programId, hash);
        const details = await program(tx, programId, true);
        const [clock] = await tx.execute<{ installation_id: string; now: Date }>('SELECT installation_id,clock_timestamp() AS now FROM overwatch_policy WHERE singleton=1');
        if (grant.installationId !== clock.installation_id || grant.programId !== programId
            || grant.deviceId !== assignment.deviceId || grant.assignmentId !== assignment.id || grant.officerUid !== assignment.officerUid)
            return held(event.id, 'Original officer or device does not match this submission');
        const requestHash = digest({ assignmentId: assignment.id, event });
        type Receipt = { request_hash: string; receivedAt: string; assignment_id: string };
        async function previous(): Promise<UploadOutcome | undefined> {
            const [row] = await tx.execute<Receipt>(
                'SELECT request_hash,received_at AS "receivedAt",assignment_id FROM feeding_events WHERE id=$1', [event.id]);
            if (row) return row.assignment_id === assignment.id && row.request_hash === requestHash
                ? { id: event.id, outcome: 'already_committed', receivedAt: new Date(row.receivedAt).toISOString() }
                : held(event.id, 'This receipt ID has different saved contents');
        }
        const saved = await previous();
        if (saved) return saved;
        const [meal] = await tx.execute<{ date: string }>('SELECT service_date::text AS date FROM feeding_meals WHERE id=$1 AND program_id=$2', [event.mealId, programId]);
        if (!meal) return held(event.id, 'The meal is outside the program');
        const captured = new Date(event.capturedAt);
        const outsideGrant = captured.getTime() < grant.issuedAt - CLOCK_ALLOWANCE || captured.getTime() >= grant.expiresAt;
        const suspiciousTime = outsideGrant || captured.getTime() > new Date(clock.now).getTime() + CLOCK_ALLOWANCE
            || programDate(captured, details.timezone) !== meal.date;
        if (outsideGrant && !recoveryReason) return held(event.id, 'Device time falls outside offline authorization');
        const [participant] = event.enrollmentId ? await tx.execute<{ code: string }>(
            'SELECT p.public_id AS code FROM feeding_enrollments e JOIN feeding_participants p ON p.id=e.participant_id WHERE e.id=$1 AND e.program_id=$2', [event.enrollmentId, programId]) : [];
        if (event.enrollmentId && !participant) return held(event.id, 'The participant is outside the program');
        if (event.kind === 'scan' && participant && participant.code !== event.publicId) return held(event.id, 'The scanned ID differs from the enrollment');
        if (event.kind === 'handover') {
            const [parent] = await tx.execute<{ valid: boolean }>(
                'SELECT (kind=\'scan\' AND assignment_id=$2 AND meal_id=$3 AND enrollment_id=$4 AND program_id=$5) AS valid FROM feeding_events WHERE id=$1',
                [event.parentId, assignment.id, event.mealId, event.enrollmentId, programId]);
            if (!parent) return retry(event.id, 'Waiting for the original scan');
            if (!parent.valid) return held(event.id, 'The original scan does not match this handover');
        }
        const [row] = await tx.execute<{ receivedAt: string }>(
            'INSERT INTO feeding_events(id,program_id,assignment_id,meal_id,enrollment_id,lookup_id,kind,parent_id,quantity,repeat_acknowledged,captured_at,offset_minutes,clock_warning,request_hash,recovered_by,recovery_reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT DO NOTHING RETURNING received_at AS "receivedAt"',
            [event.id, programId, assignment.id, event.mealId, event.enrollmentId, event.kind === 'scan' ? event.publicId : participant?.code ?? null, event.kind,
                event.kind === 'handover' ? event.parentId : null, event.kind === 'handover' ? event.quantity : null,
                event.kind === 'handover' && event.repeatAcknowledged, event.capturedAt, event.offsetMinutes, suspiciousTime, requestHash,
                recoveryReason ? actor.uid : null, recoveryReason ?? null]);
        if (!row) return await previous() ?? held(event.id, 'A handover is already linked to this scan');
        const receivedAt = new Date(row.receivedAt).toISOString();
        if (event.kind === 'handover') {
            await change(tx, programId, { kind: 'handover', row: {
                ...event, lookupId: participant?.code ?? null, receivedAt, clockWarning: suspiciousTime,
                officer: assignment.officer, device: assignment.label,
            } });
        }
        await audit(tx, request, actor, recoveryReason ? 'recovered_' + event.kind : event.kind + '_recorded', event.id);
        return { id: event.id, outcome: 'accepted', receivedAt };
    });
}

export async function uploadEvents(request: FeedingRequest, programId: string, hash: string | null, input: unknown): Promise<UploadOutcome[]> {
    const items = parse(batch, input);
    // Check authority even for a batch with no valid ciphertext.
    await request.runtime.database.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'create', 'member');
        await authorizedAssignment(tx, request, actor, programId, hash);
    });
    const outcomes: UploadOutcome[] = [];
    for (const item of items) {
        const content = await openEvent(request, item);
        outcomes.push(content ? await receive(request, programId, hash, content) : held(item.id, 'This sealed receipt could not be verified'));
    }
    return outcomes;
}

interface RecoveryClaim { actorUid: string | null; programId: string; payloadHash: string; browserHash: string | null; expiresAt: number }
export async function previewRecovery(request: FeedingRequest, programId: string, hash: string | null, input: unknown): Promise<RecoveryPreview> {
    const items = parse(batch, input);
    const events = await request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'update', 'admin');
        const preview: RecoveryPreview['events'] = [];
        for (const item of items) {
            const content = await openEvent(request, item);
            if (!content || content.grant.programId !== programId) throw new InputValidationError('A sealed receipt does not match this program');
            const { event, grant } = content;
            const assignment = await recoveryAssignment(tx, programId, grant, hash);
            const [participant] = await tx.execute<{ name: string }>(
                'SELECT p.name FROM feeding_enrollments e JOIN feeding_participants p ON p.id=e.participant_id WHERE e.id=$1 AND e.program_id=$2',
                [event.enrollmentId, programId]);
            preview.push({ id: event.id, officer: assignment.officer, kind: event.kind, capturedAt: event.capturedAt,
                quantity: event.kind === 'handover' ? event.quantity : null, participant: participant?.name ?? null });
        }
        return preview;
    });
    const claim: RecoveryClaim = { actorUid: request.context.actorUid, programId, payloadHash: digest(items), browserHash: hash, expiresAt: Date.now() + 5 * 60_000 };
    return { events, confirmation: await signCapability(request.runtime.sessionSecret, recoveryDomain, claim) };
}

export async function applyRecovery(request: FeedingRequest, programId: string, hash: string | null, input: unknown): Promise<UploadOutcome[]> {
    const { items, confirmation, reason } = parse(z.strictObject({ items: batch, confirmation: z.string().max(2048), reason: name }), input);
    const claim = await verifyCapability<RecoveryClaim>(request.runtime.sessionSecret, recoveryDomain, confirmation).catch(() => null);
    if (!claim || claim.actorUid !== request.context.actorUid || claim.programId !== programId || claim.payloadHash !== digest(items)
        || claim.browserHash !== hash || claim.expiresAt <= Date.now()) throw new InputValidationError('Preview these receipts again before applying recovery');
    const outcomes: UploadOutcome[] = [];
    for (const item of items) {
        const content = await openEvent(request, item);
        outcomes.push(content ? await receive(request, programId, hash, content, reason) : held(item.id, 'This sealed receipt could not be verified'));
    }
    return outcomes;
}

const effectiveQuantity = 'CASE correction.decision WHEN \'void\' THEN 0 WHEN \'quantity\' THEN correction.quantity ELSE e.quantity END';
const correctionJoin = ' LEFT JOIN LATERAL (SELECT decision,quantity FROM feeding_reviews r WHERE r.event_id=e.id ORDER BY r.reviewed_at DESC,r.id DESC LIMIT 1) correction ON true ';
const reviewColumns = 'r.id,r.event_id AS "eventId",a.username AS reviewer,r.decision,r.reason,r.quantity,r.reviewed_at AS "reviewedAt"';

export async function reviewHandover(request: FeedingRequest, programId: string, input: unknown): Promise<Review> {
    const data = parse(reviewInput, input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'update', 'admin');
        await program(tx, programId, true);
        const [event] = await tx.execute('SELECT id FROM feeding_events WHERE id=$1 AND program_id=$2 AND kind=\'handover\'', [data.eventId, programId]);
        if (!event) throw new PostNotFoundError('Handover not found');
        const reviewId = crypto.randomUUID();
        await tx.execute('INSERT INTO feeding_reviews(id,program_id,event_id,reviewer_uid,decision,reason,quantity) VALUES($1,$2,$3,$4,$5,$6,$7)',
            [reviewId, programId, data.eventId, actor.uid, data.decision, data.reason, 'quantity' in data ? data.quantity : null]);
        const [current] = await tx.execute<{ quantity: number }>('SELECT ' + effectiveQuantity + ' AS quantity FROM feeding_events e ' + correctionJoin + ' WHERE e.id=$1', [data.eventId]);
        await change(tx, programId, { kind: 'review', eventId: data.eventId, quantity: current.quantity });
        await audit(tx, request, actor, 'handover_reviewed', reviewId);
        const [review] = await tx.execute<Review>('SELECT '+reviewColumns+' FROM feeding_reviews r JOIN accounts a ON a.uid=r.reviewer_uid WHERE r.id=$1', [reviewId]);
        return review;
    });
}

const logQuery = z.strictObject({
    date: serviceDate.optional(), mealId: id.optional(), participant: name.optional(), officer: name.optional(),
    receipt: id.optional(), offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const PAGE = 50;
export async function ledger(request: FeedingRequest, programId: string, input: unknown): Promise<LedgerPage> {
    const filter = parse(logQuery, input);
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        const summary = 'WITH served AS (SELECT e.enrollment_id,m.service_date,m.name,' + effectiveQuantity + ' AS quantity FROM feeding_events e JOIN feeding_meals m ON m.id=e.meal_id ' + correctionJoin + ' WHERE e.program_id=$1 AND e.kind=\'handover\') ';
        const counts = await tx.execute<{ kind: string; serviceDate: string; meal: string; total: number }>(
            summary + 'SELECT \'program\' AS kind,NULL::text AS "serviceDate",NULL::text AS meal,count(DISTINCT enrollment_id)::float8 AS total FROM served WHERE quantity>0'
            + ' UNION ALL SELECT \'day\',service_date::text,NULL,count(DISTINCT enrollment_id)::float8 FROM served WHERE quantity>0 GROUP BY service_date'
            + ' UNION ALL SELECT \'meal\',service_date::text,name,sum(quantity)::float8 FROM served WHERE quantity>0 GROUP BY service_date,name ORDER BY "serviceDate",meal', [programId]);
        const effective = 'WITH effective AS (SELECT e.*,' + effectiveQuantity + ' AS effective FROM feeding_events e ' + correctionJoin + ' WHERE e.program_id=$1), '
            + 'grouped AS (SELECT effective.*,count(*) FILTER(WHERE kind=\'handover\' AND effective>0) OVER(PARTITION BY meal_id,enrollment_id) AS servings FROM effective) ';
        const rows = await tx.execute<Omit<LogRow,'reviews'>>(
            effective + 'SELECT g.id,g.kind,g.meal_id AS "mealId",g.enrollment_id AS "enrollmentId",g.lookup_id AS "lookupId",g.parent_id AS "parentId",g.quantity,g.captured_at AS "capturedAt",g.received_at AS "receivedAt",g.offset_minutes AS "offsetMinutes",g.clock_warning AS "clockWarning",g.repeat_acknowledged AS "repeatAcknowledged",a.username AS officer,d.label AS device,p.name AS participant,m.service_date::text AS "serviceDate",m.name AS meal,g.effective AS "effectiveQuantity",'
            + 'g.kind=\'handover\' AND (g.clock_warning OR g.servings>1 AND g.effective>0) AND NOT EXISTS(SELECT 1 FROM feeding_reviews r WHERE r.event_id=g.id) AS "needsReview",'
            + 'ra.username AS "recoveredBy",g.recovery_reason AS "recoveryReason" FROM grouped g JOIN feeding_meals m ON m.id=g.meal_id JOIN feeding_assignments da ON da.id=g.assignment_id JOIN feeding_devices d ON d.id=da.device_id JOIN feeding_officers o ON o.id=da.officer_id JOIN accounts a ON a.uid=o.officer_uid LEFT JOIN accounts ra ON ra.uid=g.recovered_by LEFT JOIN feeding_enrollments n ON n.id=g.enrollment_id LEFT JOIN feeding_participants p ON p.id=n.participant_id '
            + 'WHERE ($2::date IS NULL OR m.service_date=$2) AND ($3::text IS NULL OR g.meal_id=$3) AND ($4::text IS NULL OR position(lower($4) in lower(coalesce(p.name,\'\') || \' \' || coalesce(g.lookup_id,\'\')))>0) AND ($5::text IS NULL OR lower(a.username)=lower($5)) AND ($6::text IS NULL OR g.id=$6) ORDER BY g.captured_at DESC,g.id LIMIT $7 OFFSET $8',
            [programId, filter.date ?? null, filter.mealId ?? null, filter.participant ?? null, filter.officer ?? null, filter.receipt ?? null, PAGE + 1, filter.offset]);
        const page = rows.slice(0, PAGE);
        const reviews = page.length ? await tx.execute<Review>('SELECT '+reviewColumns+' FROM feeding_reviews r JOIN accounts a ON a.uid=r.reviewer_uid WHERE r.event_id=ANY($1::text[]) ORDER BY r.reviewed_at DESC,r.id DESC', [page.map(row => row.id)]) : [];
        return {
            rows: page.map(row => ({ ...row, reviews: reviews.filter(review => review.eventId === row.id) })),
            nextOffset: rows.length > PAGE ? filter.offset + PAGE : null,
            totals: {
                people: counts.find(row => row.kind === 'program')?.total ?? 0,
                byDay: counts.filter(row => row.kind === 'day').map(row => ({ serviceDate: row.serviceDate, people: row.total })),
                byMeal: counts.filter(row => row.kind === 'meal').map(row => ({ serviceDate: row.serviceDate, meal: row.meal, packages: row.total })),
            },
        };
    });
}
