import { expect, spyOn, test } from 'bun:test';
import { LineCapStyle, PDFPage } from 'pdf-lib';
import { sampleStock } from '../../modules/feeding/client/print-stock.ts';
import { renderLabels } from '../../modules/feeding/server/print.ts';

const labels = Array.from({ length: 7 }, (_, index) => {
    const publicId = 'FP-' + String(index + 1).padStart(4, '0');
    const name = 'Sample ' + (index + 1);
    return { enrollmentId: String(index), publicId, name, qrPayload: 'Feeding Program / ' + publicId + ' / ' + name };
});

test.each([
    { kind: 'wristband', rowGap: 4, cutDepthsMm: [45, 80, 45, 80] },
    { kind: 'wristband', rowGap: 0, cutDepthsMm: [43, 74, 43, 74] },
    { kind: 'card', rowGap: 4, cutDepthsMm: [] },
] as const)('$kind cut guides with a $rowGap mm row gap', async ({ kind, rowGap, cutDepthsMm }): Promise<void> => {
    const stock = { ...sampleStock[kind], left: 18, top: 12, width: 164, height: 31, columns: 1, rows: 3, rowGap };
    const lines = spyOn(PDFPage.prototype, 'drawLine');
    try {
        // The three pages contain three, three, and one label.
        await renderLabels(labels, kind, stock);
        expect(lines.mock.calls).toHaveLength(cutDepthsMm.length);
        const pointsPerMm = 72 / 25.4;
        for (const [index, [line]] of lines.mock.calls.entries()) {
            expect(line.start.x / pointsPerMm).toBeCloseTo(18);
            expect(line.end.x / pointsPerMm).toBeCloseTo(182);
            expect(stock.sheetHeight - line.start.y / pointsPerMm).toBeCloseTo(cutDepthsMm[index]);
            expect(line.end.y).toBe(line.start.y);
            expect(line.lineCap).toBe(LineCapStyle.Round);
            expect(line.dashArray?.[0]).toBe(0);
            expect(line.dashArray?.[1]).toBeGreaterThan(0);
        }
    } finally {
        lines.mockRestore();
    }
});
