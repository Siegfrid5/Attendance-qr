import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, pgSequence, pgTable, sql, text, timestamp, uniqueIndex } from '../../core/lib/db.ts';
import { accounts, sessions } from './index.ts';

const time = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
export const feedingPublicIds = pgSequence('feeding_public_ids');
export const feedingPrograms = pgTable('feeding_programs', {
    id: text('id').primaryKey(), name: text('name').notNull(), timezone: text('timezone').notNull(),
    startsOn: date('starts_on').notNull(), endsOn: date('ends_on').notNull(),
    endedAt: time('ended_at'),
    revision: bigint('revision', { mode: 'bigint' }).notNull().default(sql`0`),
}, t => [check('feeding_program_dates', sql`${t.startsOn} <= ${t.endsOn}`)]);
export const feedingMeals = pgTable('feeding_meals', {
    id: text('id').primaryKey(), programId: text('program_id').notNull().references(() => feedingPrograms.id),
    serviceDate: date('service_date').notNull(), name: text('name').notNull(),
}, t => [uniqueIndex('feeding_meal_scope').on(t.programId, t.id), uniqueIndex('feeding_meal_name').on(t.programId, t.serviceDate, sql`lower(${t.name})`)]);
export const feedingFoods = pgTable('feeding_foods', {
    id: text('id').primaryKey(), programId: text('program_id').notNull().references(() => feedingPrograms.id),
    name: text('name').notNull(), unit: text('unit').notNull(), active: boolean('active').notNull().default(true),
}, t => [uniqueIndex('feeding_food_scope').on(t.programId, t.id), uniqueIndex('feeding_food_name').on(t.programId, sql`lower(${t.name})`, t.unit)]);
export const feedingParticipants = pgTable('feeding_participants', {
    id: text('id').primaryKey(), publicId: text('public_id').notNull().unique(),
    name: text('name').notNull(), qrPayload: text('qr_payload').notNull(),
});
export const feedingEnrollments = pgTable('feeding_enrollments', {
    id: text('id').primaryKey(), programId: text('program_id').notNull().references(() => feedingPrograms.id),
    participantId: text('participant_id').notNull().references(() => feedingParticipants.id),
    requestId: text('request_id').notNull(), requestHash: text('request_hash').notNull(),
}, t => [uniqueIndex('feeding_enrollment_scope').on(t.programId, t.id),
    uniqueIndex('feeding_enrollment_participant').on(t.programId, t.participantId),
    uniqueIndex('feeding_enrollment_request').on(t.programId, t.requestId)]);
export const feedingOfficers = pgTable('feeding_officers', {
    id: text('id').primaryKey(), programId: text('program_id').notNull().references(() => feedingPrograms.id),
    officerUid: text('officer_uid').notNull().references(() => accounts.uid), active: boolean('active').notNull().default(true),
}, t => [uniqueIndex('feeding_officer_program').on(t.programId, t.officerUid), uniqueIndex('feeding_officer_scope').on(t.programId, t.id)]);
export const feedingDevices = pgTable('feeding_devices', {
    id: text('id').primaryKey(), tokenHash: text('token_hash').notNull().unique(), label: text('label').notNull(),
    revokedAt: time('revoked_at'),
});
export const feedingRemembered = pgTable('feeding_remembered', {
    deviceId: text('device_id').primaryKey().references(() => feedingDevices.id),
    actorUid: text('actor_uid').notNull().references(() => accounts.uid), tokenHash: text('token_hash').notNull().unique(),
    passwordBinding: text('password_binding').notNull(), expiresAt: time('expires_at').notNull(),
});
export const feedingDeviceSessions = pgTable('feeding_device_sessions', {
    sessionId: text('session_id').primaryKey().references(() => sessions.id, { onDelete: 'cascade' }),
    deviceId: text('device_id').notNull().references(() => feedingDevices.id),
    renewed: boolean('renewed').notNull().default(false),
}, t => [index('feeding_sessions_device').on(t.deviceId)]);
export const feedingAssignments = pgTable('feeding_assignments', {
    id: text('id').primaryKey(), programId: text('program_id').notNull(), officerId: text('officer_id').notNull(),
    deviceId: text('device_id').notNull().references(() => feedingDevices.id),
    lastContact: time('last_contact').notNull().defaultNow(), pending: integer('pending'), reportedAt: time('reported_at'),
}, t => [foreignKey({ name: 'feeding_assignment_officer', columns: [t.programId, t.officerId], foreignColumns: [feedingOfficers.programId, feedingOfficers.id] }),
    uniqueIndex('feeding_assignment_scope').on(t.programId, t.id), uniqueIndex('feeding_assignment_device').on(t.officerId, t.deviceId),
    check('feeding_assignment_pending', sql`${t.pending} >= 0`)]);
export const feedingEvents = pgTable('feeding_events', {
    id: text('id').primaryKey(), programId: text('program_id').notNull(), assignmentId: text('assignment_id').notNull(),
    mealId: text('meal_id').notNull(), enrollmentId: text('enrollment_id'), lookupId: text('lookup_id'),
    kind: text('kind').notNull(), parentId: text('parent_id'), quantity: integer('quantity'), foods: jsonb('foods'),
    repeatAcknowledged: boolean('repeat_acknowledged').notNull().default(false),
    capturedAt: time('captured_at').notNull(), offsetMinutes: integer('offset_minutes').notNull(),
    receivedAt: time('received_at').notNull().default(sql`clock_timestamp()`),
    clockWarning: boolean('clock_warning').notNull(), requestHash: text('request_hash').notNull(),
    recoveredBy: text('recovered_by').references(() => accounts.uid), recoveryReason: text('recovery_reason'),
}, t => [
    foreignKey({ name: 'feeding_event_meal', columns: [t.programId, t.mealId], foreignColumns: [feedingMeals.programId, feedingMeals.id] }),
    foreignKey({ name: 'feeding_event_enrollment', columns: [t.programId, t.enrollmentId], foreignColumns: [feedingEnrollments.programId, feedingEnrollments.id] }),
    foreignKey({ name: 'feeding_event_assignment', columns: [t.programId, t.assignmentId], foreignColumns: [feedingAssignments.programId, feedingAssignments.id] }),
    foreignKey({ name: 'feeding_event_parent', columns: [t.parentId], foreignColumns: [t.id] }),
    uniqueIndex('feeding_event_one_handover').on(t.parentId), uniqueIndex('feeding_event_scope').on(t.programId, t.id),
    index('feeding_event_history').on(t.programId, t.enrollmentId, t.capturedAt), index('feeding_event_meal_order').on(t.programId, t.mealId, t.capturedAt),
    check('feeding_event_offset', sql`${t.offsetMinutes} BETWEEN -840 AND 840`),
    check('feeding_event_shape', sql`(${t.kind} = 'scan' AND ${t.parentId} IS NULL AND ${t.quantity} IS NULL AND ${t.foods} IS NULL) OR (${t.kind} = 'handover' AND ${t.parentId} IS NOT NULL AND ${t.enrollmentId} IS NOT NULL AND ((${t.quantity} IS NOT NULL AND ${t.quantity} > 0 AND ${t.foods} IS NULL) OR (${t.quantity} IS NULL AND CASE WHEN jsonb_typeof(${t.foods}) = 'array' THEN jsonb_array_length(${t.foods}) BETWEEN 1 AND 12 ELSE false END)))`),
]);
export const feedingReviews = pgTable('feeding_reviews', {
    id: text('id').primaryKey(), programId: text('program_id').notNull(), eventId: text('event_id').notNull(),
    reviewerUid: text('reviewer_uid').notNull().references(() => accounts.uid),
    decision: text('decision').notNull(), reason: text('reason').notNull(), quantity: integer('quantity'),
    lineIndex: integer('line_index'), foodId: text('food_id'),
    reviewedAt: time('reviewed_at').notNull().default(sql`clock_timestamp()`),
}, t => [foreignKey({ name: 'feeding_review_event', columns: [t.programId, t.eventId], foreignColumns: [feedingEvents.programId, feedingEvents.id] }),
    foreignKey({ name: 'feeding_review_food', columns: [t.programId, t.foodId], foreignColumns: [feedingFoods.programId, feedingFoods.id] }),
    index('feeding_review_history').on(t.eventId, t.reviewedAt),
    check('feeding_review_line', sql`${t.lineIndex} BETWEEN 0 AND 11`),
    check('feeding_review_decision', sql`(${t.decision} IN ('keep','void') AND ${t.quantity} IS NULL AND ${t.lineIndex} IS NULL AND ${t.foodId} IS NULL) OR (${t.decision} = 'quantity' AND ${t.quantity} IS NOT NULL AND ${t.quantity} > 0 AND ${t.foodId} IS NULL) OR (${t.decision} = 'match' AND ${t.quantity} IS NULL AND ${t.lineIndex} IS NOT NULL AND ${t.foodId} IS NOT NULL)`)]);
export const feedingChanges = pgTable('feeding_changes', {
    programId: text('program_id').notNull().references(() => feedingPrograms.id),
    revision: bigint('revision', { mode: 'bigint' }).notNull(), payload: jsonb('payload').notNull(),
}, t => [uniqueIndex('feeding_change_order').on(t.programId, t.revision)]);
