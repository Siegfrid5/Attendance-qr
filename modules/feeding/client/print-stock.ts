export interface PrintStock {
    sheetWidth: number; sheetHeight: number; width: number; height: number;
    left: number; top: number; columnGap: number; rowGap: number;
    columns: number; rows: number; seamInset: number;
}
export type PrintKind = 'card' | 'wristband';

export const sampleStock: Record<PrintKind, PrintStock> = {
    card: { sheetWidth: 210, sheetHeight: 297, width: 85.6, height: 54, left: 13, top: 10, columnGap: 8, rowGap: 5, columns: 2, rows: 4, seamInset: 0 },
    wristband: { sheetWidth: 210, sheetHeight: 297, width: 90, height: 27, left: 10, top: 10, columnGap: 10, rowGap: 3, columns: 2, rows: 9, seamInset: 4 },
};
