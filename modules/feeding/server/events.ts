import { z } from '../../../core/lib/validate.ts';
import { AuthorizationError, InputValidationError, PostNotFoundError } from '../../../core/errors/index.ts';
import { signCapability, verifyCapability } from '../../../core/lib/capabilities.ts';
import type { SqlExecutor } from '../../../core/lib/db.ts';
import { EVENT_BATCH_SIZE, programDate } from '../client/contracts.ts';
import type { EventInput, FoodLine, FoodSuggestion, LedgerPage, LogRow, OfflineGrant, RecoveryPreview, Review, SealedEvent, UploadOutcome } from '../client/contracts.ts';
import { foodLineIndex, id, name, quantity, sealedEvent, serviceDate } from './validation.ts';
import { audit, authorizeFeeding, change, parse, program, programDetails } from './access.ts';
import type { FeedingRequest } from './access.ts';
import { assignmentById, authorizedAssignment } from './devices.ts';
import type { Assignment } from './devices.ts';
import { digest } from './programs.ts';
import { requireActiveFood } from './foods.ts';
import { effectiveFoods, handoutEffect, handoutTotals, receiptQuantity, receiptReview, receiptVoided } from './handouts.ts';

const batch = z.array(sealedEvent).min(1).max(EVENT_BATCH_SIZE);
const CLOCK_ALLOWANCE = 5 * 60_000;
const recoveryDomain = 'feeding:recovery:v1';
const reviewInput = z.discriminatedUnion('decision', [
    z.strictObject({ decision: z.literal('keep'), eventId: id, reason: name }),
    z.strictObject({ decision: z.literal('void'), eventId: id, reason: name }),
    z.strictObject({ decision: z.literal('quantity'), eventId: id, reason: name, quantity, lineIndex: foodLineIndex.optional() }),
    z.strictObject({ decision: z.literal('match'), eventId: id, reason: name, lineIndex: foodLineIndex, foodId: id }),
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
        const captured = new Date(event.capturedAt);
        if (details.endedAt && captured >= details.endedAt) return held(event.id, 'Captured after the program ended');
        const [meal] = await tx.execute<{ date: string }>('SELECT service_date::text AS date FROM feeding_meals WHERE id=$1 AND program_id=$2', [event.mealId, programId]);
        if (!meal) return held(event.id, 'The round is outside the program');
        const outsideGrant = captured.getTime() < grant.issuedAt - CLOCK_ALLOWANCE || captured.getTime() >= grant.expiresAt;
        const suspiciousTime = outsideGrant || captured.getTime() > new Date(clock.now).getTime() + CLOCK_ALLOWANCE
            || programDate(captured, details.timezone) !== meal.date;
        if (outsideGrant && !recoveryReason) return held(event.id, 'Device time falls outside offline authorization');
        const [participant] = event.enrollmentId ? await tx.execute<{ code: string }>(
            'SELECT p.public_id AS code FROM feeding_enrollments e JOIN feeding_participants p ON p.id=e.participant_id WHERE e.id=$1 AND e.program_id=$2', [event.enrollmentId, programId]) : [];
        if (event.enrollmentId && !participant) return held(event.id, 'The participant is outside the program');
        if (event.kind === 'scan' && participant && participant.code !== event.publicId) return held(event.id, 'The scanned ID differs from the enrollment');
        const foods = 'foods' in event ? event.foods : null;
        const recordedQuantity = 'quantity' in event ? event.quantity : null;
        if (event.kind === 'handover') {
            const [parent] = await tx.execute<{ valid: boolean }>(
                'SELECT (kind=\'scan\' AND assignment_id=$2 AND meal_id=$3 AND enrollment_id=$4 AND program_id=$5) AS valid FROM feeding_events WHERE id=$1',
                [event.parentId, assignment.id, event.mealId, event.enrollmentId, programId]);
            if (!parent) return retry(event.id, 'Waiting for the original scan');
            if (!parent.valid) return held(event.id, 'The original scan does not match this handover');
            const foodIds = foods?.flatMap(line => line.foodId ? [line.foodId] : []) ?? [];
            if (foodIds.length) {
                const suggestions = await tx.execute<Pick<FoodSuggestion, 'id' | 'name' | 'unit'>>(
                    'SELECT id,name,unit FROM feeding_foods WHERE program_id=$1 AND id=ANY($2::text[])', [programId, foodIds]);
                if (foods?.some(line => line.foodId && !suggestions.some(row => row.id === line.foodId && row.name === line.name && row.unit === line.unit)))
                    return held(event.id, 'A food suggestion does not match this program');
            }
        }
        const [row] = await tx.execute<{ receivedAt: string }>(
            'INSERT INTO feeding_events(id,program_id,assignment_id,meal_id,enrollment_id,lookup_id,kind,parent_id,quantity,repeat_acknowledged,captured_at,offset_minutes,clock_warning,request_hash,recovered_by,recovery_reason,foods) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb) ON CONFLICT DO NOTHING RETURNING received_at AS "receivedAt"',
            [event.id, programId, assignment.id, event.mealId, event.enrollmentId, event.kind === 'scan' ? event.publicId : participant?.code ?? null, event.kind,
                event.kind === 'handover' ? event.parentId : null, recordedQuantity,
                event.kind === 'handover' && event.repeatAcknowledged, event.capturedAt, event.offsetMinutes, suspiciousTime, requestHash,
                recoveryReason ? actor.uid : null, recoveryReason ?? null, foods ? JSON.stringify(foods) : null]);
        if (!row) return await previous() ?? held(event.id, 'A handover is already linked to this scan');
        const receivedAt = new Date(row.receivedAt).toISOString();
        if (event.kind === 'handover') {
            await change(tx, programId, { kind: 'handover', row: {
                ...event, quantity: recordedQuantity, lookupId: participant?.code ?? null, receivedAt, clockWarning: suspiciousTime,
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
                quantity: 'quantity' in event ? event.quantity : null, participant: participant?.name ?? null,
                ...('foods' in event ? { foods: event.foods } : {}) });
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

const reviewRows = `SELECT r.id,r.event_id AS "eventId",a.username AS reviewer,r.decision,r.reason,r.quantity,
    r.line_index AS "lineIndex",s.name AS food,r.reviewed_at AS "reviewedAt"
    FROM feeding_reviews r JOIN accounts a ON a.uid=r.reviewer_uid
    LEFT JOIN feeding_foods s ON s.program_id=r.program_id AND s.id=r.food_id`;

export async function reviewHandover(request: FeedingRequest, programId: string, input: unknown): Promise<Review> {
    const data = parse(reviewInput, input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'update', 'admin');
        await program(tx, programId, true);
        const [event] = await tx.execute<{ foods: FoodLine[] | null }>("SELECT foods FROM feeding_events WHERE id=$1 AND program_id=$2 AND kind='handover'", [data.eventId, programId]);
        if (!event) throw new PostNotFoundError('Handover not found');
        const lineIndex = 'lineIndex' in data ? data.lineIndex : undefined;
        if (data.decision === 'quantity' || data.decision === 'match') {
            if (event.foods ? lineIndex === undefined || !event.foods[lineIndex] : lineIndex !== undefined)
                throw new InputValidationError('Choose a food line on this handout');
        }
        if (data.decision === 'match') await requireActiveFood(tx, programId, data.foodId);
        const reviewId = crypto.randomUUID();
        await tx.execute('INSERT INTO feeding_reviews(id,program_id,event_id,reviewer_uid,decision,reason,quantity,line_index,food_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [reviewId, programId, data.eventId, actor.uid, data.decision, data.reason, 'quantity' in data ? data.quantity : null,
                lineIndex ?? null, data.decision === 'match' ? data.foodId : null]);
        await change(tx, programId, { kind: 'review', eventId: data.eventId, ...await handoutEffect(tx, data.eventId) });
        await audit(tx, request, actor, 'handover_reviewed', reviewId);
        const [review] = await tx.execute<Review>(reviewRows + ' WHERE r.id=$1', [reviewId]);
        return review;
    });
}

const logQuery = z.strictObject({
    date: serviceDate.optional(), mealId: id.optional(), participant: name.optional(), officer: name.optional(),
    receipt: id.optional(), unmatched: z.literal('1').optional(), offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const PAGE = 50;
export async function ledger(request: FeedingRequest, programId: string, input: unknown): Promise<LedgerPage> {
    const filter = parse(logQuery, input);
    return request.runtime.database.transaction(async tx => {
        await authorizeFeeding(tx, request, 'view', 'admin');
        const details = programDetails(await program(tx, programId, 'share'));
        const totals = await handoutTotals(tx, programId);
        const rows = await tx.execute<Omit<LogRow,'reviews'>>(`WITH effective AS (
            SELECT e.*,${receiptQuantity} AS effective,${receiptVoided} AS voided
            FROM feeding_events e ${receiptReview} WHERE e.program_id=$1
        ), grouped AS (
            SELECT effective.*,count(*) FILTER(WHERE kind='handover' AND NOT voided) OVER(PARTITION BY meal_id,enrollment_id) AS servings FROM effective
        ) SELECT e.id,e.kind,e.meal_id AS "mealId",e.enrollment_id AS "enrollmentId",e.lookup_id AS "lookupId",e.parent_id AS "parentId",
            e.quantity,e.foods,e.captured_at AS "capturedAt",e.received_at AS "receivedAt",e.offset_minutes AS "offsetMinutes",
            e.clock_warning AS "clockWarning",e.repeat_acknowledged AS "repeatAcknowledged",a.username AS officer,d.label AS device,
            p.name AS participant,m.service_date::text AS "serviceDate",m.name AS meal,e.effective AS "effectiveQuantity",
            ${effectiveFoods} AS "effectiveFoods",e.voided,
            e.kind='handover' AND (e.clock_warning OR e.servings>1 AND NOT e.voided)
                AND NOT EXISTS(SELECT 1 FROM feeding_reviews r WHERE r.event_id=e.id AND r.line_index IS NULL) AS "needsReview",
            ra.username AS "recoveredBy",e.recovery_reason AS "recoveryReason"
            FROM grouped e JOIN feeding_meals m ON m.id=e.meal_id JOIN feeding_assignments da ON da.id=e.assignment_id
            JOIN feeding_devices d ON d.id=da.device_id JOIN feeding_officers o ON o.id=da.officer_id JOIN accounts a ON a.uid=o.officer_uid
            LEFT JOIN accounts ra ON ra.uid=e.recovered_by LEFT JOIN feeding_enrollments n ON n.id=e.enrollment_id
            LEFT JOIN feeding_participants p ON p.id=n.participant_id
            WHERE ($2::date IS NULL OR m.service_date=$2) AND ($3::text IS NULL OR e.meal_id=$3)
            AND ($4::text IS NULL OR position(lower($4) in lower(coalesce(p.name,'') || ' ' || coalesce(e.lookup_id,'')))>0)
            AND ($5::text IS NULL OR lower(a.username)=lower($5)) AND ($6::text IS NULL OR e.id=$6)
            AND (NOT $9::boolean OR NOT e.voided AND EXISTS (
                SELECT 1 FROM jsonb_array_elements(e.foods) WITH ORDINALITY AS f(item,position)
                WHERE f.item->>'foodId' IS NULL AND NOT EXISTS (
                    SELECT 1 FROM feeding_reviews r WHERE r.event_id=e.id AND r.line_index=f.position-1 AND r.decision='match'
                )
            )) ORDER BY e.captured_at DESC,e.id LIMIT $7 OFFSET $8`,
            [programId, filter.date ?? null, filter.mealId ?? null, filter.participant ?? null, filter.officer ?? null, filter.receipt ?? null, PAGE + 1, filter.offset, !!filter.unmatched]);
        const page = rows.slice(0, PAGE);
        const reviews = page.length ? await tx.execute<Review>(reviewRows + ' WHERE r.event_id=ANY($1::text[]) ORDER BY r.reviewed_at DESC,r.id DESC', [page.map(row => row.id)]) : [];
        return {
            program: details,
            rows: page.map(row => ({ ...row, reviews: reviews.filter(review => review.eventId === row.id) })),
            nextOffset: rows.length > PAGE ? filter.offset + PAGE : null,
            totals,
        };
    });
}
