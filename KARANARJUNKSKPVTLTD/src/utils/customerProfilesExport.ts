/**
 * Exports for POS Billing → Customers → Customer Profiles (PDF / Excel / CSV).
 *
 * The rows are the page's table rows exactly as shown: same filters, same order,
 * same figures (customer books + live partner payments). Nothing here filters,
 * sorts or recalculates. Amounts are written in full (₹1,234.50), not the
 * table's compact ₹1.2K, the same way the other ERP list exports write them.
 *
 * Libraries load only when an export is run.
 */
import { fmtINR } from './gstCalculator';
import { PDF_SAFE, textAsImage } from './paymentsExport';
import { erpDateKey } from './dateRanges';
import { formatDayKey } from './customerProfilesFilter';

export type CustomerExportFormat = 'pdf' | 'excel' | 'csv';

export interface CustomerExportRow {
    name: string;
    type: string;          // as the Type badge shows it
    phone: string;         // '' when unknown
    village: string;
    taluka: string;
    district: string;
    outstanding: number;
    lastPurchase: string;  // 'YYYY-MM-DD', '' when the customer has no bills
    totalSales: number;
}

/** Active filters, worded for the PDF heading (describes state only). */
export interface CustomerExportMeta {
    filters: string;       // '' when no filter is active
}

export const CUSTOMER_EXPORT_HEADERS = [
    'Customer Name', 'Type', 'Phone', 'Village', 'Taluka', 'District',
    'Outstanding', 'Last Purchase', 'Total Sales',
];

const orDash = (v: string) => v?.trim() || '—';
const fileName = (ext: string) => `customer-profiles-${erpDateKey()}.${ext}`;

// ─── CSV ──────────────────────────────────────────────────────────────────────

// Same guard as the Payments / Sales Returns exports: typed text never runs as a
// formula, while phone numbers ("+91 …") stay as they are.
const FORMULA_LIKE = /^[=@\t\r]|^[+-](?![\d\s.,;+-]*$)/;

export async function buildCustomersCsv(rows: CustomerExportRow[]): Promise<string> {
    const { default: Papa } = await import('papaparse');
    return Papa.unparse({
        fields: CUSTOMER_EXPORT_HEADERS,
        data: rows.map(r => [
            orDash(r.name), r.type, orDash(r.phone), orDash(r.village), orDash(r.taluka), orDash(r.district),
            r.outstanding.toFixed(2), r.lastPurchase || '—', r.totalSales.toFixed(2),
        ]),
    }, { escapeFormulae: FORMULA_LIKE });
}

// ─── Excel ────────────────────────────────────────────────────────────────────

const INR_FORMAT = '"₹"#,##0.00';
const excelDate = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) return '—';
    const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
    return { t: 'n', v: serial, z: 'dd mmm yyyy' };
};

export async function buildCustomersWorkbook(rows: CustomerExportRow[]) {
    const { utils } = await import('xlsx'); // named, so the shared bundle stays trimmed
    const amount = (n: number) => ({ t: 'n', v: n, z: INR_FORMAT });
    const sheet = utils.aoa_to_sheet([
        CUSTOMER_EXPORT_HEADERS,
        ...rows.map(r => [
            orDash(r.name), r.type, orDash(r.phone), orDash(r.village), orDash(r.taluka), orDash(r.district),
            amount(r.outstanding), excelDate(r.lastPurchase), amount(r.totalSales),
        ]),
    ]);
    sheet['!cols'] = [28, 14, 15, 18, 16, 16, 15, 14, 15].map(wch => ({ wch }));
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, 'Customer Profiles');
    return book;
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

// mm; fills A4 landscape between 10 mm margins (277 mm).
const PDF_WIDTHS = [50, 22, 26, 30, 28, 28, 30, 26, 37];
const PDF_FONT_PT = 8; // must match paymentsExport.textAsImage
const PDF_PADDING = 1.8;
const AMOUNT_COLUMNS = [6, 8];

export async function buildCustomersPdf(rows: CustomerExportRow[], meta: CustomerExportMeta) {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'), import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    const outstanding = rows.reduce((s, r) => s + r.outstanding, 0);
    const sales = rows.reduce((s, r) => s + r.totalSales, 0);

    doc.setFontSize(14);
    doc.text('Customer Profiles', 10, 13);
    doc.setFontSize(9);
    doc.text(
        `${rows.length} customer${rows.length === 1 ? '' : 's'} · Outstanding: Rs. ${fmtINR(outstanding)} · Total sales: Rs. ${fmtINR(sales)} · Generated ${formatDayKey(erpDateKey())}`,
        10, 19,
    );
    let startY = 23;
    if (meta.filters) {
        const line = `Filters: ${meta.filters}`;
        if (PDF_SAFE.test(line)) {
            const lines: string[] = doc.splitTextToSize(line, 277);
            doc.text(lines, 10, 23.5);
            startY = 23.5 + 4 * lines.length;
        } else {
            // A Marathi / Hindi search term or district: drawn by the browser.
            const image = textAsImage(line, 277);
            doc.addImage(image.data, 'PNG', 10, 21, image.width, image.height);
            startY = 21 + image.height + 2;
        }
    }

    const images = new Map<string, ReturnType<typeof textAsImage>>();
    autoTable(doc, {
        head: [CUSTOMER_EXPORT_HEADERS],
        body: rows.map(r => [
            orDash(r.name), r.type, orDash(r.phone), orDash(r.village), orDash(r.taluka), orDash(r.district),
            `Rs. ${fmtINR(r.outstanding)}`, formatDayKey(r.lastPurchase), `Rs. ${fmtINR(r.totalSales)}`,
        ]),
        startY,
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
            // Marathi / Hindi names and places: drawn by the browser so they don't come out garbled.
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

export async function downloadCustomers(format: CustomerExportFormat, rows: CustomerExportRow[], meta: CustomerExportMeta) {
    if (format === 'pdf') {
        (await buildCustomersPdf(rows, meta)).save(fileName('pdf'));
    } else if (format === 'excel') {
        const { writeFile } = await import('xlsx');
        writeFile(await buildCustomersWorkbook(rows), fileName('xlsx'));
    } else {
        // The BOM makes Excel read the file as UTF-8 (Marathi/Hindi text, "—").
        downloadBlob(new Blob(['﻿' + await buildCustomersCsv(rows)], { type: 'text/csv;charset=utf-8;' }), fileName('csv'));
    }
}
