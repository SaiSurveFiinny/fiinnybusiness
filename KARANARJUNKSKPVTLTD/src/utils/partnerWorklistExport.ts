/**
 * PDF / Excel writers for Worklist → Partners (Partner Worklist).
 *
 * Callers pass the partners exactly as the table shows them (WorklistPage's
 * `processedRetailers`: date period, Outstanding view, column filters and sort
 * already applied), the visible columns in on-screen order, and the table's own
 * grand-total figures (`worklistSummary`). Nothing here filters, sorts or
 * recalculates any amount.
 *
 * CSV is not here on purpose: the existing Partner Worklist CSV keeps its own
 * fixed layout in WorklistPage so anything already reading it keeps working.
 *
 * Libraries load only when an export is run.
 */
import { PDF_SAFE, textAsImage } from './paymentsExport';

export type PartnerExportFormat = 'pdf' | 'excel';

/** One partner as the table displays it. */
export interface PartnerExportRow {
    name: string;
    contact: string;
    district: string;
    salespersons: string[];     // [] = Unassigned
    portfolio: string;
    totalInvoice: number;       // computedTotalSales for the selected period
    paymentReceived: number;    // computedTotalPaid
    outstanding: number;        // computedOutstanding
    lastPaymentDate: string;    // YYYY-MM-DD or ''
    lastBillDate: string;       // YYYY-MM-DD or ''
    promiseDate: string;        // YYYY-MM-DD or ''
}

/** The table's grand-total row (WorklistPage `worklistSummary`), passed through as is. */
export interface PartnerExportSummary {
    retailerCount: number;
    contactCount: number;
    salespersonCount: number;
    totalInvoiceAmount: number;
    totalPaymentReceived: number;
    totalOutstanding: number;
}

export type PartnerExportColumn =
    | 'name' | 'contact' | 'district' | 'salesperson' | 'portfolio'
    | 'totalInvoice' | 'paymentReceived' | 'outstanding'
    | 'lastPayment' | 'lastBillDate' | 'promiseDate';

export interface PartnerExportContext {
    period: string;          // "All Time", "This Month (01 Dec 2026 to 14 Dec 2026)", …
    filters: string[];       // active filters, worded for people
    sort: string | null;     // active sort, worded for people
}

type Kind = 'text' | 'count' | 'money' | 'date';
type Value = string | number | null;

interface ColumnDef {
    header: string;
    kind: Kind;
    pdfWidth: number;        // mm, before stretching the flexible columns
    flex?: boolean;
    xlsWidth: number;        // characters
    value: (r: PartnerExportRow) => Value;
    /** Same cell as the table's grand-total row; null = "—" there. */
    total: (s: PartnerExportSummary) => Value;
}

const none = () => null;

export const PARTNER_EXPORT_COLUMNS: Record<PartnerExportColumn, ColumnDef> = {
    name:            { header: 'Retailer Name',        kind: 'text',  pdfWidth: 40, flex: true, xlsWidth: 32, value: r => r.name,     total: s => `Total (${s.retailerCount})` },
    contact:         { header: 'Contact',              kind: 'text',  pdfWidth: 24, xlsWidth: 15, value: r => r.contact,  total: s => s.contactCount },
    district:        { header: 'District',             kind: 'text',  pdfWidth: 24, flex: true, xlsWidth: 16, value: r => r.district, total: none },
    salesperson:     { header: 'Salesperson',          kind: 'text',  pdfWidth: 30, flex: true, xlsWidth: 24,
                       value: r => (r.salespersons.length ? r.salespersons.join('; ') : 'Unassigned'), total: s => s.salespersonCount },
    portfolio:       { header: 'Portfolio',            kind: 'text',  pdfWidth: 17, xlsWidth: 10, value: r => r.portfolio, total: none },
    totalInvoice:    { header: 'Total Invoice Amount', kind: 'money', pdfWidth: 27, xlsWidth: 18, value: r => r.totalInvoice,    total: s => s.totalInvoiceAmount },
    paymentReceived: { header: 'Payment Received',     kind: 'money', pdfWidth: 27, xlsWidth: 17, value: r => r.paymentReceived, total: s => s.totalPaymentReceived },
    outstanding:     { header: 'Outstanding',          kind: 'money', pdfWidth: 25, xlsWidth: 15, value: r => r.outstanding,     total: s => s.totalOutstanding },
    lastPayment:     { header: 'Last Payment',         kind: 'date',  pdfWidth: 20, xlsWidth: 13, value: r => r.lastPaymentDate, total: none },
    lastBillDate:    { header: 'Last Bill Date',       kind: 'date',  pdfWidth: 20, xlsWidth: 13, value: r => r.lastBillDate,    total: none },
    promiseDate:     { header: 'Promise Date',         kind: 'date',  pdfWidth: 20, xlsWidth: 13, value: r => r.promiseDate,     total: none },
};

const isRight = (k: Kind) => k === 'money' || k === 'count';
const stamp = () => new Date().toISOString().slice(0, 10);
const fileName = (ext: string) => `karanarjun-worklist-${stamp()}.${ext}`;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** yyyy-mm-dd → "11 Dec 2026" (timezone-independent); anything else as is. */
export const displayIsoDate = (d: string) => {
    const m = ISO_DATE.exec(d);
    if (!m) return d;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
        .toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

// ─── Excel ────────────────────────────────────────────────────────────────────

const INR_FORMAT = '"₹"#,##0.00';

function excelCell(kind: Kind, v: Value) {
    if (v === null || v === '') return null;                     // blank cell
    if (kind === 'date' && typeof v === 'string') {
        const m = ISO_DATE.exec(v);
        if (!m) return v;
        const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
        return { t: 'n', v: serial, z: 'dd mmm yyyy' };
    }
    if (typeof v === 'string') return v;                         // text stays text (contact numbers too)
    if (kind === 'money') return { t: 'n', v, z: INR_FORMAT };
    return { t: 'n', v };
}

export async function buildPartnerWorklistWorkbook(
    rows: PartnerExportRow[],
    columns: PartnerExportColumn[],
    summary: PartnerExportSummary,
) {
    const { utils } = await import('xlsx'); // named, so the shared bundle stays trimmed
    const defs = columns.map(c => PARTNER_EXPORT_COLUMNS[c]);
    const sheet = utils.aoa_to_sheet([
        defs.map(d => d.header),
        ...rows.map(r => defs.map(d => excelCell(d.kind, d.value(r)))),
        // Grand-total row, below the data so sorting/filtering the data in Excel leaves it alone.
        defs.map(d => excelCell(d.kind === 'date' ? 'text' : d.kind, d.total(summary))),
    ]);
    sheet['!cols'] = defs.map(d => ({ wch: d.xlsWidth }));
    sheet['!autofilter'] = { ref: utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: defs.length - 1 } }) };
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, 'Partner Worklist');
    return book;
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

const PAGE_W = 297;           // A4 landscape, mm
const MARGIN = 10;
const USABLE_W = PAGE_W - 2 * MARGIN;
const PDF_FONT_PT = 8;        // must match paymentsExport.textAsImage
const PDF_PADDING = 1.8;

/** Column widths that fill the page: spare (or missing) width goes to the flexible columns. */
export function pdfColumnWidths(columns: PartnerExportColumn[]): number[] {
    const defs = columns.map(c => PARTNER_EXPORT_COLUMNS[c]);
    const base = defs.reduce((s, d) => s + d.pdfWidth, 0);
    const flexBase = defs.reduce((s, d) => s + (d.flex ? d.pdfWidth : 0), 0);
    const spare = USABLE_W - base;
    if (flexBase === 0) return defs.map(d => d.pdfWidth * (USABLE_W / base));
    return defs.map(d => (d.flex ? d.pdfWidth + spare * (d.pdfWidth / flexBase) : d.pdfWidth));
}

/** Same number text as the table cells (₹ written as "Rs." in the heading — the PDF font has no ₹). */
function pdfText(kind: Kind, v: Value): string {
    if (v === null || v === '') return '—';
    if (kind === 'money') return (Number(v) || 0).toLocaleString('en-IN');
    if (kind === 'date') return displayIsoDate(String(v));
    return String(v);
}

export async function buildPartnerWorklistPdf(
    rows: PartnerExportRow[],
    columns: PartnerExportColumn[],
    summary: PartnerExportSummary,
    context: PartnerExportContext,
) {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'), import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    const defs = columns.map(c => PARTNER_EXPORT_COLUMNS[c]);
    const widths = pdfColumnWidths(columns);
    const outstandingCol = columns.indexOf('outstanding');

    // ── Title block ──
    doc.setFontSize(14);
    doc.text('Partner Worklist', MARGIN, 13);
    doc.setFontSize(9);
    const lines = [
        `${rows.length} partner${rows.length === 1 ? '' : 's'} · Period: ${context.period} · Generated ${displayIsoDate(stamp())}`,
        `Filters: ${context.filters.length ? context.filters.join('; ') : 'None'}`
            + (context.sort ? ` · Sorted by ${context.sort}` : ''),
    ];
    let y = 19;
    for (const line of lines) {
        if (PDF_SAFE.test(line)) {
            const wrapped: string[] = doc.splitTextToSize(line, USABLE_W);
            doc.text(wrapped, MARGIN, y);
            y += wrapped.length * 4;
        } else {
            // A Marathi / Hindi search term: drawn by the browser so it isn't garbled.
            const image = textAsImage(line, USABLE_W);
            doc.addImage(image.data, 'PNG', MARGIN, y - 3, image.width, image.height);
            y += image.height + 1;
        }
    }

    // ── Table (grand-total row as the footer, on the last page) ──
    const images = new Map<string, ReturnType<typeof textAsImage>>();
    autoTable(doc, {
        head: [defs.map(d => (d.kind === 'money' ? `${d.header} (Rs.)` : d.header))],
        body: rows.map(r => defs.map(d => pdfText(d.kind, d.value(r)))),
        foot: [defs.map(d => pdfText(d.kind === 'date' ? 'text' : d.kind, d.total(summary)))],
        startY: y + 1,
        margin: { top: MARGIN, right: MARGIN, bottom: 12, left: MARGIN },
        showHead: 'everyPage',
        showFoot: 'lastPage',
        rowPageBreak: 'avoid',
        styles: { fontSize: PDF_FONT_PT, cellPadding: PDF_PADDING, overflow: 'linebreak', valign: 'top' },
        headStyles: { fillColor: [5, 150, 105], textColor: 255, valign: 'middle' },
        footStyles: { fillColor: [229, 231, 235], textColor: [17, 24, 39], fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [245, 247, 246] },
        columnStyles: Object.fromEntries(widths.map((cellWidth, i) => [
            i, { cellWidth, halign: isRight(defs[i].kind) ? 'right' as const : 'left' as const },
        ])),
        didParseCell: data => {
            const def = defs[data.column.index];
            // columnStyles don't reach the heading/total rows; keep amounts lined up.
            if (data.section !== 'body') {
                if (isRight(def.kind)) data.cell.styles.halign = 'right';
                return;
            }
            // Outstanding in red when due, as on screen.
            if (data.column.index === outstandingCol && (rows[data.row.index]?.outstanding ?? 0) > 0) {
                data.cell.styles.textColor = [220, 38, 38];
                data.cell.styles.fontStyle = 'bold';
            }
            const text = data.cell.text.join('\n');
            if (PDF_SAFE.test(text)) return;
            // Marathi / Hindi names: drawn by the browser.
            const image = textAsImage(String(data.cell.raw ?? ''), widths[data.column.index] - 2 * PDF_PADDING);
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
        doc.text(`Page ${p} of ${pages}`, PAGE_W - MARGIN, 204, { align: 'right' });
    }
    return doc;
}

// ─── Download ─────────────────────────────────────────────────────────────────

export async function downloadPartnerWorklist(
    format: PartnerExportFormat,
    rows: PartnerExportRow[],
    columns: PartnerExportColumn[],
    summary: PartnerExportSummary,
    context: PartnerExportContext,
) {
    if (format === 'pdf') {
        (await buildPartnerWorklistPdf(rows, columns, summary, context)).save(fileName('pdf'));
    } else {
        const { writeFile } = await import('xlsx');
        writeFile(await buildPartnerWorklistWorkbook(rows, columns, summary), fileName('xlsx'));
    }
}
