import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { BarcodeFormat, EncodeHintType, QRCodeDecoderErrorCorrectionLevel, QRCodeWriter } from '@zxing/library';
import { grayscale, LineCapStyle, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { PDFFont } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { InputValidationError } from '../../../core/errors/index.ts';
import { printSelectionSchema } from './validation.ts';
import type { Label } from '../client/contracts.ts';
import { columnsPerRow, labelsPerPage, type PrintKind, type PrintStock } from '../client/print-stock.ts';
import { audit, authorizeFeeding, parse, program } from './access.ts';
import type { FeedingRequest } from './access.ts';
import { labels } from './programs.ts';

const requireFromHere = createRequire(import.meta.url);
const mmToPoints = 72 / 25.4;
const black = rgb(0, 0, 0);
const hint = new Map([
    [EncodeHintType.CHARACTER_SET, 'UTF-8'],
    [EncodeHintType.MARGIN, '4'],
    [EncodeHintType.ERROR_CORRECTION, QRCodeDecoderErrorCorrectionLevel.M.toString()],
]);
const subsets = ['latin','latin-ext','vietnamese','cyrillic','cyrillic-ext','greek','greek-ext','devanagari'];

interface Typeface { font: PDFFont; characters: Set<number> }
interface TextRun { font: PDFFont; text: string }
async function loadTypefaces(pdf: PDFDocument, labels: Label[]): Promise<Typeface[]> {
    const result: Typeface[] = [];
    const remaining = new Set(labels.flatMap(label => Array.from(label.name, character => character.codePointAt(0)!)));
    for (const subset of subsets) {
        const font = await pdf.embedFont(await readFile(requireFromHere.resolve('@fontsource/noto-sans/files/noto-sans-' + subset + '-400-normal.woff')), { subset: true });
        const characters = new Set(font.getCharacterSet());
        result.push({ font, characters });
        for (const codePoint of remaining) if (characters.has(codePoint)) remaining.delete(codePoint);
        if (!remaining.size) return result;
    }
    throw new InputValidationError('The print font does not cover a selected label name');
}

function runs(text: string, fonts: Typeface[]): TextRun[] {
    const result: TextRun[] = [];
    for (const character of text) {
        const codePoint = character.codePointAt(0)!;
        const face = fonts.find(item => item.characters.has(codePoint))!;
        const prior = result.at(-1);
        if (prior?.font === face.font) prior.text += character;
        else result.push({ font: face.font, text: character });
    }
    return result;
}
function measure(text: string, fonts: Typeface[], size: number): number {
    return runs(text, fonts).reduce((sum, run) => sum + run.font.widthOfTextAtSize(run.text, size), 0);
}

export async function renderLabels(rows: Label[], kind: PrintKind, stock: PrintStock): Promise<Uint8Array> {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const fonts = await loadTypefaces(pdf, rows);
    const ids = await pdf.embedFont(StandardFonts.HelveticaBold);
    const columns = columnsPerRow(kind, stock);
    const perPage = labelsPerPage(kind, stock);
    const padding = (kind === 'card' ? 3 : 2) * mmToPoints;
    for (let pageIndex = 0; pageIndex < rows.length; pageIndex += perPage) {
        const page = pdf.addPage([stock.sheetWidth * mmToPoints, stock.sheetHeight * mmToPoints]);
        rows.slice(pageIndex, pageIndex + perPage).forEach((label, index) => {
            const l = (stock.left + index % columns * (stock.width + stock.columnGap) + stock.seamInset) * mmToPoints + padding;
            const h = stock.height * mmToPoints;
            const top = page.getHeight() - (stock.top + Math.floor(index / columns) * (stock.height + stock.rowGap)) * mmToPoints;
            if (kind === 'wristband' && index > 0) {
                const cutY = top + stock.rowGap * mmToPoints / 2;
                page.drawLine({
                    start: { x: stock.left * mmToPoints, y: cutY },
                    end: { x: (stock.left + stock.width) * mmToPoints, y: cutY },
                    thickness: 0.85, color: grayscale(0.45), lineCap: LineCapStyle.Round, dashArray: [0, 4],
                });
            }
            const usableWidth = (stock.width - 2 * stock.seamInset) * mmToPoints - 2 * padding;
            const qrWidth = Math.min(h - 2 * padding, usableWidth * 0.52);
            const qr = new QRCodeWriter().encode(label.qrPayload, BarcodeFormat.QR_CODE, 1, 1, hint);
            const units = qr.getWidth();
            const dot = qrWidth / units;
            if (dot / mmToPoints < 0.28) throw new InputValidationError('The selected stock is too small for a readable QR');
            for (let row = 0; row < units; row++) {
                for (let col = 0; col < units; col++) {
                    if (qr.get(col, row)) page.drawRectangle({ x: l + col * dot, y: top - (h - qrWidth) / 2 - (row + 1) * dot, width: dot, height: dot, color: black });
                }
            }
            const width = usableWidth - qrWidth - padding;
            const naturalSize = kind === 'card' ? 14 : 10;
            const size = Math.min(naturalSize, width / measure(label.name, fonts, 1));
            const chunks = size >= 8 ? [label.name] : wrapName(label.name, width, fonts, 8);
            if (chunks.length > 3 || chunks.some(line => measure(line, fonts, 8) > width))
                throw new InputValidationError('The selected stock is too small to print the approved name');
            const fontSize = Math.max(8, size);
            const textX = l + qrWidth + padding;
            const textY = top - h / 2 + (chunks.length - 1) * fontSize / 2;
            chunks.forEach((line, lineIndex) => {
                let x = textX;
                for (const run of runs(line, fonts)) {
                    page.drawText(run.text, { x, y: textY - lineIndex * (fontSize + 2), size: fontSize, font: run.font, color: black });
                    x += run.font.widthOfTextAtSize(run.text, fontSize);
                }
            });
            page.drawText(label.publicId, { x: textX, y: textY - (chunks.length - 1) * (fontSize + 2) - 13, size: 8, font: ids, color: black });
        });
    }
    return pdf.save();
}

function wrapName(text: string, width: number, fonts: Typeface[], size: number): string[] {
    const lines: string[] = [];
    let current = '';
    for (const word of text.split(/\s+/u)) {
        const next = current ? current + ' ' + word : word;
        if (current && measure(next, fonts, size) > width) {
            lines.push(current);
            current = word;
        } else current = next;
    }
    return [...lines, current];
}

export async function printSelected(request: FeedingRequest, programId: string, input: unknown): Promise<{ bytes: Uint8Array; kind: PrintKind }> {
    const { kind, stock, selected } = parse(printSelectionSchema, input);
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'view', 'admin');
        const rows = await labels(tx, programId, selected);
        const bytes = await renderLabels(rows, kind, stock);
        await audit(tx, request, actor, 'labels_exported', programId);
        return { bytes, kind };
    });
}

export async function acknowledgeLabelDownload(request: FeedingRequest, programId: string): Promise<{ downloaded: true }> {
    return request.logger.transaction(async tx => {
        const actor = await authorizeFeeding(tx, request, 'view', 'admin');
        await program(tx, programId, true);
        const [state] = await tx.execute<{ exported: boolean; downloaded: boolean }>(`SELECT
            EXISTS(SELECT 1 FROM logs WHERE module='feeding' AND target_uid=$1 AND actor_uid=$2 AND action='labels_exported') AS exported,
            EXISTS(SELECT 1 FROM logs WHERE module='feeding' AND target_uid=$1 AND action='labels_downloaded') AS downloaded`, [programId, actor.uid]);
        if (!state.exported) throw new InputValidationError('Download a label PDF first');
        if (!state.downloaded) await audit(tx, request, actor, 'labels_downloaded', programId);
        return { downloaded: true };
    });
}
