/**
 * Exports for POS Billing → Sales Returns.
 *
 *  • Table export (PDF / Excel / CSV): the rows exactly as the page shows them
 *    (same search result, same order). Nothing here filters, sorts or recalculates.
 *  • Return documents: one combined PDF of the credit notes behind those rows,
 *    each drawn by its existing print layout (POS: PosInvoicePreview element,
 *    B2B: the GST credit-note HTML) — the caller builds them the same way the
 *    page's Print buttons do. Each document starts on its own page.
 *
 * Libraries load only when an export is run.
 */
import type { ReactElement } from 'react';
import { fmtINR } from './gstCalculator';
import { PDF_SAFE, textAsImage } from './paymentsExport';
import { appendHtmlToPdf, appendReactToPdf, type PdfTarget } from './htmlToPdf';

export type SalesReturnTableFormat = 'pdf' | 'excel' | 'csv';

export interface SalesReturnExportRow {
    billNo: string;
    type: string;            // 'POS' | 'B2B'
    customer: string;
    mobile: string;          // '' when unknown
    billDate: string;        // as shown (yyyy-mm-dd for saved bills)
    billAmount: number;
    returnedAmount: number;
    creditNotes: string;     // credit-note numbers, newest first
    returnDate: string;      // latest return date
    status: string;
}

const HEADERS = [
    'Original Bill No', 'Type', 'Customer / Retailer', 'Mobile Number', 'Bill Date',
    'Bill Amount', 'Returned Amount', 'Credit Note No(s)', 'Return Date', 'Status',
];

const orDash = (v: string) => v || '—';
const stamp = () => new Date().toISOString().slice(0, 10);
const tableFileName = (ext: string) => `sales-returns-${stamp()}.${ext}`;

/** yyyy-mm-dd → '09 Dec 2026'; anything else is shown as is. */
const displayDate = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) return orDash(d);
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

// ─── CSV ──────────────────────────────────────────────────────────────────────

// Same guard as the Payments export: typed text never runs as a formula, while
// phone numbers ("+91 …") stay as they are.
const FORMULA_LIKE = /^[=@\t\r]|^[+-](?![\d\s.,;+-]*$)/;

export async function buildSalesReturnsCsv(rows: SalesReturnExportRow[]): Promise<string> {
    const { default: Papa } = await import('papaparse');
    return Papa.unparse({
        fields: HEADERS,
        data: rows.map(r => [
            r.billNo, r.type, r.customer, orDash(r.mobile), r.billDate,
            r.billAmount.toFixed(2), r.returnedAmount.toFixed(2),
            orDash(r.creditNotes), r.returnDate, r.status,
        ]),
    }, { escapeFormulae: FORMULA_LIKE });
}

// ─── Excel ────────────────────────────────────────────────────────────────────

const INR_FORMAT = '"₹"#,##0.00';
const excelDate = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) return orDash(d);
    const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
    return { t: 'n', v: serial, z: 'dd mmm yyyy' };
};

export async function buildSalesReturnsWorkbook(rows: SalesReturnExportRow[]) {
    const { utils } = await import('xlsx');
    const amount = (n: number) => ({ t: 'n', v: n, z: INR_FORMAT });
    const sheet = utils.aoa_to_sheet([
        HEADERS,
        ...rows.map(r => [
            r.billNo, r.type, r.customer, orDash(r.mobile), excelDate(r.billDate),
            amount(r.billAmount), amount(r.returnedAmount),
            orDash(r.creditNotes), excelDate(r.returnDate), r.status,
        ]),
    ]);
    sheet['!cols'] = [20, 8, 28, 16, 14, 16, 16, 26, 14, 12].map(wch => ({ wch }));
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, 'Sales Returns');
    return book;
}

// ─── PDF (table) ──────────────────────────────────────────────────────────────

// mm; fills A4 landscape between 10 mm margins (277 mm).
const PDF_WIDTHS = [30, 14, 46, 26, 22, 27, 27, 40, 24, 21];
const PDF_FONT_PT = 8; // must match paymentsExport.textAsImage
const PDF_PADDING = 1.8;
const AMOUNT_COLUMNS = [5, 6];

export async function buildSalesReturnsPdf(rows: SalesReturnExportRow[]) {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'), import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    const returnedTotal = rows.reduce((s, r) => s + r.returnedAmount, 0);

    doc.setFontSize(14);
    doc.text('Sales Returns', 10, 13);
    doc.setFontSize(9);
    doc.text(
        `${rows.length} record${rows.length === 1 ? '' : 's'} · Total returned: Rs. ${fmtINR(returnedTotal)} · Generated ${displayDate(stamp())}`,
        10, 19,
    );

    const images = new Map<string, ReturnType<typeof textAsImage>>();
    autoTable(doc, {
        head: [HEADERS],
        body: rows.map(r => [
            r.billNo, r.type, r.customer, orDash(r.mobile), displayDate(r.billDate),
            `Rs. ${fmtINR(r.billAmount)}`, `Rs. ${fmtINR(r.returnedAmount)}`,
            orDash(r.creditNotes), displayDate(r.returnDate), r.status,
        ]),
        startY: 23,
        margin: { top: 10, right: 10, bottom: 12, left: 10 },
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        styles: { fontSize: PDF_FONT_PT, cellPadding: PDF_PADDING, overflow: 'linebreak', valign: 'top' },
        headStyles: { fillColor: [5, 150, 105], textColor: 255 },
        columnStyles: Object.fromEntries(PDF_WIDTHS.map((cellWidth, i) => [
            i, { cellWidth, halign: AMOUNT_COLUMNS.includes(i) ? 'right' as const : 'left' as const },
        ])),
        didParseCell: data => {
            if (data.section === 'head' && AMOUNT_COLUMNS.includes(data.column.index)) data.cell.styles.halign = 'right';
            const text = data.cell.text.join('\n');
            if (data.section !== 'body' || PDF_SAFE.test(text)) return;
            // Marathi / Hindi names: drawn by the browser so they don't come out garbled.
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

function downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadSalesReturnsTable(format: SalesReturnTableFormat, rows: SalesReturnExportRow[]) {
    if (format === 'pdf') {
        (await buildSalesReturnsPdf(rows)).save(tableFileName('pdf'));
    } else if (format === 'excel') {
        const { writeFile } = await import('xlsx');
        writeFile(await buildSalesReturnsWorkbook(rows), tableFileName('xlsx'));
    } else {
        // The BOM makes Excel read the file as UTF-8 (Marathi/Hindi text, "—").
        downloadBlob(new Blob(['﻿' + await buildSalesReturnsCsv(rows)], { type: 'text/csv;charset=utf-8;' }), tableFileName('csv'));
    }
}

// ─── Combined return documents PDF ────────────────────────────────────────────

/** Paper sizes of the existing layouts (printable width in CSS px at 96 dpi). */
const POS_A5 = { widthPx: 763, format: 'a5', orientation: 'landscape', marginMm: 4 } as const;   // PosInvoicePreview @page A5 landscape, 4 mm
const POS_A4 = { widthPx: 718, format: 'a4', orientation: 'portrait', marginMm: 10 } as const;   // PosInvoicePreview @page A4, 10 mm
const B2B_CN = { widthPx: 718, format: 'a4', orientation: 'portrait', marginMm: 10 } as const;   // b2bCreditNoteHtml @page A4 portrait, 10 mm

export type ReturnDocument =
    | { kind: 'pos'; label: string; element: ReactElement; billFormat: 'A5' | 'A4' }
    | { kind: 'b2b'; label: string; html: string };

export interface ReturnDocumentsResult { fileName: string; count: number; failed: string[] }

/**
 * Renders every document, in the order given, into one PDF and downloads it.
 * A document that fails to render is skipped and reported; the rest still export.
 */
export async function downloadReturnDocumentsPdf(
    docs: ReturnDocument[],
    onProgress?: (done: number, total: number) => void,
): Promise<ReturnDocumentsResult> {
    const target: PdfTarget = {};
    const failed: string[] = [];
    let count = 0;
    onProgress?.(0, docs.length);
    for (let i = 0; i < docs.length; i++) {
        const d = docs[i];
        try {
            if (d.kind === 'pos') await appendReactToPdf(target, d.element, d.billFormat === 'A5' ? POS_A5 : POS_A4);
            else await appendHtmlToPdf(target, d.html, B2B_CN);
            count++;
        } catch (e) {
            console.error('Return document export failed:', d.label, e);
            failed.push(d.label);
        }
        onProgress?.(i + 1, docs.length);
    }
    if (!target.pdf || count === 0) throw new Error('None of the return documents could be created.');
    const fileName = `sales-return-credit-notes-${stamp()}.pdf`;
    target.pdf.save(fileName);
    return { fileName, count, failed };
}
