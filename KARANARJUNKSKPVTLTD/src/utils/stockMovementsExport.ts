/**
 * Exports for Inventory → Stock Movement History (PDF / Excel / CSV).
 *
 * The rows are the table's rows exactly as shown: same search, filters and
 * order (utils/stockMovementList). Nothing here filters, sorts or recalculates.
 * Libraries load only when an export is run.
 */
import { PDF_SAFE, textAsImage } from './paymentsExport';
import { erpDateKey } from './dateRanges';
import { formatIsoDate } from './billFilters';

export type StockMovementExportFormat = 'pdf' | 'excel' | 'csv';

export interface StockMovementExportRow {
    date: string;             // business day 'YYYY-MM-DD', '' when unknown
    type: string;             // 'Purchase' | 'POS Return' | …
    source: string;           // 'Purchase Invoice' | 'B2B Sales Return' | …
    reference: string;        // invoice / bill / credit-note / debit-note number
    againstInvoice: string;   // sales returns: the original invoice, '' otherwise
    product: string;
    batch: string;
    qtyIn: number;
    qtyOut: number;
    remainingBatch: number | null;
    remainingTotal: number | null;
}

export const STOCK_MOVEMENT_EXPORT_HEADERS = [
    'Date', 'Type', 'Source', 'Reference No', 'Against Invoice', 'Product', 'Batch',
    'Qty In', 'Qty Out', 'Remaining (Batch)', 'Remaining (Total)',
];
const QTY_COLUMNS = [7, 8, 9, 10];

const orDash = (v: string) => v?.trim() || '—';
const fileName = (ext: string) => `stock-movements-${erpDateKey()}.${ext}`;
const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
const fmtQty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

// ─── CSV ──────────────────────────────────────────────────────────────────────

// Same guard as the other list exports: typed text never runs as a formula.
const FORMULA_LIKE = /^[=@\t\r]|^[+-](?![\d\s.,;+-]*$)/;

export async function buildStockMovementsCsv(rows: StockMovementExportRow[]): Promise<string> {
    const { default: Papa } = await import('papaparse');
    return Papa.unparse({
        fields: STOCK_MOVEMENT_EXPORT_HEADERS,
        data: rows.map(r => [
            r.date || '—', r.type, orDash(r.source), orDash(r.reference), orDash(r.againstInvoice),
            orDash(r.product), orDash(r.batch),
            r.qtyIn ? String(r.qtyIn) : '', r.qtyOut ? String(r.qtyOut) : '',
            finite(r.remainingBatch) ? String(r.remainingBatch) : '—',
            finite(r.remainingTotal) ? String(r.remainingTotal) : '—',
        ]),
    }, { escapeFormulae: FORMULA_LIKE });
}

// ─── Excel ────────────────────────────────────────────────────────────────────

const QTY_FORMAT = '#,##0.###';
const excelDate = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) return '—';
    const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
    return { t: 'n', v: serial, z: 'dd mmm yyyy' };
};
const excelQty = (v: number | null, blankZero: boolean) =>
    !finite(v) ? '—' : blankZero && v === 0 ? '' : { t: 'n', v, z: QTY_FORMAT };

export async function buildStockMovementsWorkbook(rows: StockMovementExportRow[]) {
    const { utils } = await import('xlsx'); // named, so the shared bundle stays trimmed
    const sheet = utils.aoa_to_sheet([
        STOCK_MOVEMENT_EXPORT_HEADERS,
        ...rows.map(r => [
            excelDate(r.date), r.type, orDash(r.source), orDash(r.reference), orDash(r.againstInvoice),
            orDash(r.product), orDash(r.batch),
            excelQty(r.qtyIn, true), excelQty(r.qtyOut, true),
            excelQty(r.remainingBatch, false), excelQty(r.remainingTotal, false),
        ]),
    ]);
    sheet['!cols'] = [13, 15, 18, 18, 18, 32, 16, 10, 10, 16, 16].map(wch => ({ wch }));
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, 'Stock Movements');
    return book;
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

// mm; fills A4 landscape between 10 mm margins (277 mm).
const PDF_WIDTHS = [20, 22, 28, 28, 26, 55, 26, 16, 16, 20, 20];
const PDF_FONT_PT = 8; // must match paymentsExport.textAsImage
const PDF_PADDING = 1.6;

export async function buildStockMovementsPdf(rows: StockMovementExportRow[], filters: string, summary: string) {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'), import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });

    doc.setFontSize(14);
    doc.text('Stock Movement History', 10, 13);
    doc.setFontSize(9);
    doc.text(`${summary} · Generated ${formatIsoDate(erpDateKey())}`, 10, 19);
    let startY = 23;
    if (filters) {
        const line = `Filters: ${filters}`;
        if (PDF_SAFE.test(line)) {
            const lines: string[] = doc.splitTextToSize(line, 277);
            doc.text(lines, 10, 23.5);
            startY = 23.5 + 4 * lines.length;
        } else {
            const image = textAsImage(line, 277); // Marathi / Hindi search text
            doc.addImage(image.data, 'PNG', 10, 21, image.width, image.height);
            startY = 21 + image.height + 2;
        }
    }

    const images = new Map<string, ReturnType<typeof textAsImage>>();
    autoTable(doc, {
        head: [STOCK_MOVEMENT_EXPORT_HEADERS],
        body: rows.map(r => [
            formatIsoDate(r.date || null), r.type, orDash(r.source), orDash(r.reference), orDash(r.againstInvoice),
            orDash(r.product), orDash(r.batch),
            r.qtyIn ? `+${fmtQty(r.qtyIn)}` : '—', r.qtyOut ? `-${fmtQty(r.qtyOut)}` : '—',
            finite(r.remainingBatch) ? fmtQty(r.remainingBatch) : '—',
            finite(r.remainingTotal) ? fmtQty(r.remainingTotal) : '—',
        ]),
        startY,
        margin: { top: 10, right: 10, bottom: 12, left: 10 },
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        styles: { fontSize: PDF_FONT_PT, cellPadding: PDF_PADDING, overflow: 'linebreak', valign: 'top' },
        headStyles: { fillColor: [5, 150, 105], textColor: 255, fontSize: 7.5 },
        columnStyles: Object.fromEntries(PDF_WIDTHS.map((cellWidth, i) => [
            i, { cellWidth, halign: QTY_COLUMNS.includes(i) ? 'right' as const : 'left' as const },
        ])),
        didParseCell: data => {
            if (data.section === 'head' && QTY_COLUMNS.includes(data.column.index)) data.cell.styles.halign = 'right';
            const text = data.cell.text.join('\n');
            if (data.section !== 'body' || PDF_SAFE.test(text)) return;
            // Marathi / Hindi product names: drawn by the browser so they don't come out garbled.
            const image = textAsImage(String(data.cell.raw ?? ''), PDF_WIDTHS[data.column.index] - 2 * PDF_PADDING);
            images.set(`${data.row.index}:${data.column.index}`, image);
            data.cell.text = [''];
            data.cell.styles.minCellHeight = image.height + 2 * PDF_PADDING;
        },
        didDrawCell: data => {
            const image = data.section === 'body' ? images.get(`${data.row.index}:${data.column.index}`) : undefined;
            if (image) doc.addImage(image.data, 'PNG', data.cell.x + PDF_PADDING, data.cell.y + PDF_PADDING, image.width, image.height);
        },
    });

    const pages = doc.getNumberOfPages();
    for (let p = 1; p <= pages; p++) {
        doc.setPage(p);
        doc.setFontSize(8);
        doc.text(`Page ${p} of ${pages}`, 287, 204, { align: 'right' });
    }
    return doc;
}

// ─── Download ─────────────────────────────────────────────────────────────────

function downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadStockMovements(format: StockMovementExportFormat, rows: StockMovementExportRow[], filters: string, summary: string) {
    if (format === 'pdf') {
        (await buildStockMovementsPdf(rows, filters, summary)).save(fileName('pdf'));
    } else if (format === 'excel') {
        const { writeFile } = await import('xlsx');
        writeFile(await buildStockMovementsWorkbook(rows), fileName('xlsx'));
    } else {
        // The BOM makes Excel read the file as UTF-8 (Marathi/Hindi text, "—").
        downloadBlob(new Blob(['﻿' + await buildStockMovementsCsv(rows)], { type: 'text/csv;charset=utf-8;' }), fileName('csv'));
    }
}
