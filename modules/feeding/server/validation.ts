import { z } from '../../../core/lib/validate.ts';
import { MAX_PACKAGE_QUANTITY, PUBLIC_ID } from '../client/contracts.ts';

export const id = z.uuid();
export const serviceDate = z.iso.date();
export const publicId = z.string().regex(PUBLIC_ID);
export const name = z.string().trim().min(1).max(100).refine(value => value.isWellFormed() && !/[\u0000-\u001f\u007f]/u.test(value)).transform(value => value.normalize('NFC'));
export const quantity = z.number().int().min(1).max(MAX_PACKAGE_QUANTITY);
export const revision = z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(value => BigInt(value) <= 9223372036854775807n);
const eventBase = { id, mealId: id, capturedAt: z.iso.datetime(), offsetMinutes: z.number().int().min(-840).max(840) };
const eventInput = z.discriminatedUnion('kind', [
    z.strictObject({ ...eventBase, kind: z.literal('scan'), publicId: publicId.nullable(), enrollmentId: id.nullable() }),
    z.strictObject({ ...eventBase, kind: z.literal('handover'), enrollmentId: id, parentId: id, quantity, repeatAcknowledged: z.boolean() }),
]);
export const offlineGrant = z.strictObject({
    version: z.literal(1), installationId: id, deviceId: id, officerUid: z.string().min(1), programId: id,
    assignmentId: id, issuedAt: z.number().int().positive(), expiresAt: z.number().int().positive(),
    actions: z.tuple([z.literal('history'), z.literal('scan'), z.literal('handover')]),
});
export const sealedPayload = z.strictObject({ grant: z.string().max(4096), event: eventInput });
export const sealedEvent = z.strictObject({ id, ciphertext: z.string().min(1).max(6144) });

const mm = z.number().finite().min(0).max(1000);
const size = mm.min(10);
export const stockSchema = z.strictObject({
    sheetWidth: size, sheetHeight: size, width: size, height: size,
    left: mm, top: mm, columnGap: mm, rowGap: mm,
    columns: z.number().int().min(1).max(12), rows: z.number().int().min(1).max(30), seamInset: mm,
}).refine(s => s.left + s.columns * s.width + (s.columns - 1) * s.columnGap <= s.sheetWidth + 1e-6
    && s.top + s.rows * s.height + (s.rows - 1) * s.rowGap <= s.sheetHeight + 1e-6
    && s.width - 2 * s.seamInset >= 28);
