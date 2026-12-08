import { z } from '../../../core/lib/validate.ts';
import { foodUnits, MAX_FOOD_LINES, MAX_FOOD_NAME_LENGTH, MAX_PACKAGE_QUANTITY, PUBLIC_ID } from '../client/contracts.ts';
import { columnsPerRow } from '../client/print-stock.ts';

export const id = z.uuid();
export const serviceDate = z.iso.date();
export const publicId = z.string().regex(PUBLIC_ID);
export const name = z.string().trim().min(1).max(100).refine(value => value.isWellFormed() && !/[\u0000-\u001f\u007f]/u.test(value)).transform(value => value.normalize('NFC'));
export const quantity = z.number().int().min(1).max(MAX_PACKAGE_QUANTITY);
export const foodName = name.pipe(z.string().max(MAX_FOOD_NAME_LENGTH));
export const foodUnit = z.enum(foodUnits);
export const foodLineIndex = z.number().int().min(0).max(MAX_FOOD_LINES - 1);
export const revision = z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(value => BigInt(value) <= 9223372036854775807n);
const eventBase = { id, mealId: id, capturedAt: z.iso.datetime(), offsetMinutes: z.number().int().min(-840).max(840) };
const handoverBase = { ...eventBase, kind: z.literal('handover'), enrollmentId: id, parentId: id };
const foodLine = z.strictObject({ name: foodName, unit: foodUnit, quantity, foodId: id.nullable() });
const foodLines = z.array(foodLine).min(1).max(MAX_FOOD_LINES).refine(lines =>
    new Set(lines.map(line => line.name.toLocaleLowerCase('en') + '\u0000' + line.unit)).size === lines.length);
const eventInput = z.union([
    z.strictObject({ ...eventBase, kind: z.literal('scan'), publicId: publicId.nullable(), enrollmentId: id.nullable() }),
    z.strictObject({ ...handoverBase, quantity, repeatAcknowledged: z.boolean() }),
    z.strictObject({ ...handoverBase, foods: foodLines, repeatAcknowledged: z.boolean() }),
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
const stockSchema = z.strictObject({
    sheetWidth: size, sheetHeight: size, width: size, height: size,
    left: mm, top: mm, columnGap: mm, rowGap: mm,
    columns: z.number().int().min(1).max(12), rows: z.number().int().min(1).max(30), seamInset: mm,
});
export const printSelectionSchema = z.strictObject({
    kind: z.enum(['card','wristband']), stock: stockSchema,
    selected: z.array(id).min(1).max(100).refine(values => new Set(values).size === values.length),
}).refine(({ kind, stock }) => {
    const columns = columnsPerRow(kind, stock);
    return stock.left + columns * stock.width + (columns - 1) * stock.columnGap <= stock.sheetWidth + 1e-6
        && stock.top + stock.rows * stock.height + (stock.rows - 1) * stock.rowGap <= stock.sheetHeight + 1e-6
        && stock.width - 2 * stock.seamInset >= 28;
});
