export const FEEDING_API = '/api/modules/feeding';
export const PAGE_SIZE = 100;
export const EVENT_BATCH_SIZE = 20;
export const MAX_PACKAGE_QUANTITY = 1000;
export const MAX_FOOD_LINES = 12;
export const MAX_FOOD_NAME_LENGTH = 60;
export const PUBLIC_ID = /^FP-[0-9]{4,19}$/;
export const foodUnits = ['pack', 'bottle', 'piece', 'serving', 'cup', 'bag', 'box', 'can'] as const;
export type FoodUnit = typeof foodUnits[number];
export interface FoodAmount { name: string; unit: FoodUnit | 'package'; quantity: number }
export interface FoodLine extends FoodAmount { unit: FoodUnit; foodId: string | null }
export interface FoodSuggestion { id: string; name: string; unit: FoodUnit; active: boolean }

export interface Program { id: string; name: string; timezone: string; startsOn: string; endsOn: string; endedAt: string | null }
export interface Meal { id: string; serviceDate: string; name: string }
export interface Participant { enrollmentId: string; publicId: string; name: string }
export interface Label extends Participant { qrPayload: string }
export interface SetupStatus {
    rounds: number; firstRound: string | null; firstDate: string | null; officers: number;
    participants: number; labelsExported: boolean; labelsDownloaded: boolean; foods: number;
}
export interface DeviceStatus { deviceId: string; label: string; staff: string; lastContact: string; pending: number | null; reportedAt: string | null; revoked: boolean }
export interface LedgerEvent {
    id: string; kind: 'scan' | 'handover'; mealId: string; enrollmentId: string | null;
    lookupId: string | null; parentId: string | null; quantity: number | null; foods?: FoodLine[] | null; capturedAt: string;
    receivedAt: string; offsetMinutes: number; clockWarning: boolean; repeatAcknowledged: boolean;
    officer: string; device: string;
}
export interface Review {
    id: string; eventId: string; reviewer: string; decision: 'keep' | 'void' | 'quantity' | 'match'; reason: string;
    quantity: number | null; lineIndex: number | null; food: string | null; reviewedAt: string;
}
export interface ReviewEffect { quantity: number | null; foods?: FoodAmount[] | null; voided?: boolean }
export interface LogRow extends LedgerEvent {
    participant: string | null; serviceDate: string; meal: string; effectiveQuantity: number | null;
    effectiveFoods: FoodAmount[] | null; voided: boolean; needsReview: boolean; reviews: Review[];
    recoveredBy: string | null; recoveryReason: string | null;
}
export interface Reports {
    people: number; handouts: number; byDay: { serviceDate: string; people: number; handouts: number }[];
    byRound: { serviceDate: string; round: string; handouts: number }[]; byFood: FoodAmount[];
}
export interface LedgerPage { program: Program; rows: LogRow[]; nextOffset: number | null; totals: Reports }
export type Change = { kind: 'meal'; row: Meal } | { kind: 'participant'; row: Participant }
    | { kind: 'food'; row: FoodSuggestion } | { kind: 'handover'; row: LedgerEvent }
    | ({ kind: 'review'; eventId: string } & ReviewEffect);
export interface DeltaPage { program: Program; changes: Change[]; next: string; through: string; complete: boolean }

interface EventBase { id: string; mealId: string; capturedAt: string; offsetMinutes: number }
export type EventInput = EventBase & ({ kind: 'scan'; publicId: string | null; enrollmentId: string | null }
    | ({ kind: 'handover'; enrollmentId: string; parentId: string; repeatAcknowledged: boolean }
        & ({ quantity: number } | { foods: FoodLine[] })));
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
    events: { id: string; officer: string; kind: EventInput['kind']; capturedAt: string; participant: string | null; quantity: number | null; foods?: FoodLine[] }[];
    confirmation: string;
}

export function unitLabel(unit: FoodAmount['unit'], quantity: number): string {
    return quantity === 1 ? unit : unit === 'box' ? 'boxes' : unit + 's';
}

export function handoutFoods(foods: FoodAmount[] | null | undefined, quantity: number | null): FoodAmount[] {
    return foods ?? (quantity ? [{ name: 'Food unspecified', unit: 'package', quantity }] : []);
}

export function foodSummary(foods: FoodAmount[]): string {
    return new Intl.ListFormat('en').format(foods.map(food => `${food.quantity} ${unitLabel(food.unit, food.quantity)} of ${food.name.toLocaleLowerCase('en')}`));
}

export function programDate(date: Date, timezone: string): string {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function programStatus(program: Program): 'Upcoming' | 'Ongoing' | 'Finished' {
    const today = programDate(new Date(), program.timezone);
    if (program.endedAt || today > program.endsOn) return 'Finished';
    return today < program.startsOn ? 'Upcoming' : 'Ongoing';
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
