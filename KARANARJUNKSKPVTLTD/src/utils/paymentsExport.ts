/**
 * PDF / Excel / CSV writers for Worklist → Payments → All Payments.
 *
 * Callers pass the rows already filtered and sorted for the screen; nothing here
 * filters, sorts or recalculates. Libraries load only when an export is run.
 */
import { fmtINR } from './gstCalculator';

export type PaymentExportFormat = 'pdf' | 'excel' | 'csv';

export interface PaymentExportRow {
    retailerName: string;
    mobileNumber: string;
    paymentDate: string;      // yyyy-mm-dd
    invoiceNumber: string;
    paymentAmount: number;
    invoiceAmount: number | null;
    outstandingAmount: number | null;
    status: string;
    paymentMethod: string;
    reference: string;
}

const HEADERS = [
    'Retailer', 'Mobile Number', 'Payment Date', 'Invoice No', 'Payment',
    'Invoice Amt', 'Outstanding', 'Status', 'Method', 'Reference',
];

export const formatPaymentDate = (d: string) =>
    d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

const orDash = (v: string) => v || '—';

const fileName = (ext: string) => `payments-${new Date().toISOString().slice(0, 10)}.${ext}`;

// ─── CSV ──────────────────────────────────────────────────────────────────────

// Stops spreadsheet apps running typed-in text as a formula, while leaving
// phone numbers ("+91 …") and negative amounts untouched.
const FORMULA_LIKE = /^[=@\t\r]|^[+-](?![\d\s.,;+-]*$)/;

export async function buildPaymentsCsv(rows: PaymentExportRow[]): Promise<string> {
    const { default: Papa } = await import('papaparse');
    const amount = (n: number | null) => (n == null ? '' : n.toFixed(2));
    return Papa.unparse({
        fields: HEADERS,
        data: rows.map(r => [
            r.retailerName,
            orDash(r.mobileNumber),
            r.paymentDate,
            r.invoiceNumber,
            amount(r.paymentAmount),
            amount(r.invoiceAmount),
            amount(r.outstandingAmount),
            r.status,
            r.paymentMethod,
            orDash(r.reference),
        ]),
    }, { escapeFormulae: FORMULA_LIKE });
}

// ─── Excel ────────────────────────────────────────────────────────────────────

const INR_FORMAT = '"₹"#,##0.00';

/** yyyy-mm-dd → Excel day serial (timezone-independent); other text is kept as is. */
const excelDate = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) return orDash(d);
    const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
    return { t: 'n', v: serial, z: 'dd mmm yyyy' };
};

export async function buildPaymentsWorkbook(rows: PaymentExportRow[]) {
    const { utils } = await import('xlsx'); // named, so the shared bundle stays trimmed
    const amount = (n: number | null) => (n == null ? '' : { t: 'n', v: n, z: INR_FORMAT });
    const sheet = utils.aoa_to_sheet([
        HEADERS,
        ...rows.map(r => [
            r.retailerName,
            orDash(r.mobileNumber),
            excelDate(r.paymentDate),
            r.invoiceNumber,
            amount(r.paymentAmount),
            amount(r.invoiceAmount),
            amount(r.outstandingAmount),
            r.status,
            r.paymentMethod,
            orDash(r.reference),
        ]),
    ]);
    sheet['!cols'] = [28, 18, 14, 20, 16, 16, 16, 12, 12, 32].map(wch => ({ wch }));
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, 'Payments');
    return book;
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

// Column widths in mm; they fill A4 landscape between 10 mm margins (277 mm).
const PDF_WIDTHS = [40, 27, 23, 33, 28, 28, 28, 21, 18, 31];
const PDF_FONT_PT = 8;
const PDF_PADDING = 1.8;
const AMOUNT_COLUMNS = [4, 5, 6];

// Characters jsPDF's built-in fonts can draw. Anything else (Marathi/Hindi, ₹)
// would come out garbled, so those cells are drawn by the browser instead.
export const PDF_SAFE = /^[\t\n\r\x20-\x7E\xA0-\xFF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;

export function textAsImage(text: string, widthMm: number) {
    const PX_PER_MM = 10;
    const fontPx = PDF_FONT_PT * 0.3528 * PX_PER_MM;
    const lineHeight = fontPx * 1.4;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(widthMm * PX_PER_MM);
    const ctx = canvas.getContext('2d')!;
    const font = `${fontPx}px sans-serif`;
    ctx.font = font;

    const lines: string[] = [];
    text.split(/\r?\n/).forEach(paragraph => {
        let line = '';
        // Break between words; a single word wider than the column is broken by character.
        paragraph.split(/(\s+)/).forEach(word => {
            if (ctx.measureText(line + word).width <= canvas.width) { line += word; return; }
            if (line.trim()) { lines.push(line.trimEnd()); line = ''; }
            for (const ch of Array.from(word.trimStart())) {
                if (line && ctx.measureText(line + ch).width > canvas.width) { lines.push(line); line = ''; }
                line += ch;
            }
        });
        lines.push(line);
    });

    canvas.height = Math.ceil(lines.length * lineHeight);
    ctx.font = font; // resizing a canvas resets its context
    ctx.fillStyle = '#1f2937';
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => ctx.fillText(l, 0, (i + 0.5) * lineHeight));
    return { data: canvas.toDataURL('image/png'), width: widthMm, height: canvas.height / PX_PER_MM };
}

export async function buildPaymentsPdf(rows: PaymentExportRow[], totalReceived: number) {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'), import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    const amount = (n: number | null) => (n == null ? '—' : `Rs. ${fmtINR(n)}`);

    doc.setFontSize(14);
    doc.text('All Payments', 10, 13);
    doc.setFontSize(9);
    doc.text(
        `${rows.length} payment${rows.length === 1 ? '' : 's'} · Total received: Rs. ${fmtINR(totalReceived)} · Generated ${formatPaymentDate(new Date().toISOString())}`,
        10, 19,
    );

    const images = new Map<string, ReturnType<typeof textAsImage>>();

    autoTable(doc, {
        head: [HEADERS],
        body: rows.map(r => [
            r.retailerName,
            orDash(r.mobileNumber),
            formatPaymentDate(r.paymentDate),
            r.invoiceNumber,
            amount(r.paymentAmount),
            amount(r.invoiceAmount),
            amount(r.outstandingAmount),
            r.status,
            r.paymentMethod,
            orDash(r.reference),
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
            // columnStyles don't reach the heading row; keep amount headings over their figures.
            if (data.section === 'head' && AMOUNT_COLUMNS.includes(data.column.index)) data.cell.styles.halign = 'right';
            const text = data.cell.text.join('\n');
            if (data.section !== 'body' || PDF_SAFE.test(text)) return;
            const raw = String(data.cell.raw ?? '');
            const image = textAsImage(raw, PDF_WIDTHS[data.column.index] - 2 * PDF_PADDING);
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

export async function downloadPayments(format: PaymentExportFormat, rows: PaymentExportRow[], totalReceived: number) {
    if (format === 'pdf') {
        (await buildPaymentsPdf(rows, totalReceived)).save(fileName('pdf'));
    } else if (format === 'excel') {
        const { writeFile } = await import('xlsx');
        writeFile(await buildPaymentsWorkbook(rows), fileName('xlsx'));
    } else {
        // The BOM makes Excel read the file as UTF-8 (Marathi/Hindi text, "—").
        const blob = new Blob(['﻿' + await buildPaymentsCsv(rows)], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName('csv');
        a.click();
        URL.revokeObjectURL(url);
    }
}
