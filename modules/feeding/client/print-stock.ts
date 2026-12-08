export interface PrintStock {
    sheetWidth: number; sheetHeight: number; width: number; height: number;
    left: number; top: number; columnGap: number; rowGap: number;
    columns: number; rows: number; seamInset: number;
}
export type PrintKind = 'card' | 'wristband';

export function columnsPerRow(kind: PrintKind, stock: PrintStock): number {
    return kind === 'wristband' ? 1 : stock.columns;
}

export function labelsPerPage(kind: PrintKind, stock: PrintStock): number {
    return columnsPerRow(kind, stock) * stock.rows;
}

export const sampleStock: Record<PrintKind, PrintStock> = {
    card: { sheetWidth: 210, sheetHeight: 297, width: 85.6, height: 54, left: 13, top: 10, columnGap: 8, rowGap: 5, columns: 2, rows: 4, seamInset: 0 },
    wristband: { sheetWidth: 210, sheetHeight: 297, width: 190, height: 37, left: 10, top: 10, columnGap: 0, rowGap: 3, columns: 1, rows: 7, seamInset: 4 },
};
