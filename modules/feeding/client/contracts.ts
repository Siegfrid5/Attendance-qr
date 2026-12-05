export const FEEDING_API = '/api/modules/feeding';
export const PAGE_SIZE = 100;
export const EVENT_BATCH_SIZE = 20;
export const MAX_PACKAGE_QUANTITY = 1000;
export const PUBLIC_ID = /^FP-[0-9]{4,19}$/;

export interface Program { id: string; name: string; timezone: string; startsOn: string; endsOn: string }
export interface Meal { id: string; serviceDate: string; name: string }
export interface Participant { enrollmentId: string; publicId: string; name: string }
export interface Label extends Participant { qrPayload: string }
export interface DeviceStatus { deviceId: string; label: string; staff: string; lastContact: string; pending: number | null; reportedAt: string | null; revoked: boolean }
export interface LedgerEvent {
    id: string; kind: 'scan' | 'handover'; mealId: string; enrollmentId: string | null;
    lookupId: string | null; parentId: string | null; quantity: number | null; capturedAt: string;
    receivedAt: string; offsetMinutes: number; clockWarning: boolean; repeatAcknowledged: boolean;
    officer: string; device: string;
}
export interface Review { id: string; eventId: string; reviewer: string; decision: 'keep' | 'void' | 'quantity'; reason: string; quantity: number | null; reviewedAt: string }
export interface LogRow extends LedgerEvent { participant: string | null; serviceDate: string; meal: string; effectiveQuantity: number | null; needsReview: boolean; reviews: Review[]; recoveredBy: string | null; recoveryReason: string | null }
export interface Reports {
    people: number; byDay: { serviceDate: string; people: number }[];
    byMeal: { serviceDate: string; meal: string; packages: number }[];
}
export interface LedgerPage { rows: LogRow[]; nextOffset: number | null; totals: Reports }
export type Change = { kind: 'meal'; row: Meal } | { kind: 'participant'; row: Participant }
    | { kind: 'handover'; row: LedgerEvent } | { kind: 'review'; eventId: string; quantity: number };
export interface DeltaPage { changes: Change[]; next: string; through: string; complete: boolean }

interface EventBase { id: string; mealId: string; capturedAt: string; offsetMinutes: number }
export type EventInput = EventBase & ({ kind: 'scan'; publicId: string | null; enrollmentId: string | null }
    | { kind: 'handover'; enrollmentId: string; parentId: string; quantity: number; repeatAcknowledged: boolean });
export interface OfflineGrant {
    version: 1; installationId: string; deviceId: string; officerUid: string; programId: string; assignmentId: string;
    issuedAt: number; expiresAt: number; actions: ['history','scan','handover'];
}
export interface SealedEvent { id: string; ciphertext: string }
export interface Preparation {
    program: Program; grant: string; scope: OfflineGrant; checkpoint: string; serverTime: string;
    signingKey: JsonWebKey; queueKey: JsonWebKey; deviceLabel: string;
}
export type UploadOutcome = { id: string; outcome: 'accepted' | 'already_committed'; receivedAt: string }
    | { id: string; outcome: 'held' | 'retry'; reason: string };
export interface RecoveryPreview {
    events: { id: string; officer: string; kind: EventInput['kind']; capturedAt: string; participant: string | null; quantity: number | null }[];
    confirmation: string;
}

export function programDate(date: Date, timezone: string): string {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function formatProgramTime(value: string, timezone: string): string {
    const date = new Date(value);
    const time = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit', hour12: true }).format(date);
    const day = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: '2-digit', month: 'long', year: 'numeric' }).format(date);
    return time + ' · ' + day;
}

export function readPublicId(value: string): string | null {
    const trimmed = value.trim();
    const fromLabel = /^Feeding Program \/ (FP-[0-9]{4,19}) \/ /u.exec(trimmed)?.[1];
    const candidate = fromLabel ?? trimmed.toUpperCase();
    return PUBLIC_ID.test(candidate) ? candidate : null;
}
