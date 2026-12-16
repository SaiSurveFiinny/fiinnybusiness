/**
 * Exports for GST Report → B2B / B2C Small.
 *
 * The tables are built here as plain rows (unit-tested); the PDF / Excel / CSV /
 * print writers below only lay those rows out, so every format carries the same
 * figures the screen shows. Headings are English on purpose — these files go to
 * the accountant. Libraries load only when an export is run.
 */
import { fmtINR, round2 } from './gstCalculator';
import { formatIsoDate } from './billFilters';
import { PDF_SAFE, textAsImage } from './paymentsExport';
import type { B2BRegister, B2csRegister, RegisterClass, RegisterDoc } from './gstr1';

export type RegisterExportFormat = 'pdf' | 'excel' | 'csv';
export type RegisterCell = string | number;

export interface RegisterTable {
    /** Sheet name / section heading. */
    name: string;
    head: string[];
    /** Dates are 'YYYY-MM-DD' strings; amounts are numbers. */
    body: RegisterCell[][];
    /** Totals row aligned with `head` ('' where a column has no total). */
    foot: RegisterCell[];
    dateColumns: number[];
    amountColumns: number[];
    /** Relative column widths (PDF and Excel). */
    weights: number[];
}

export interface RegisterExportMeta {
    /** 'GST B2B Register' */
    title: string;
    businessName: string;
    gstin: string;
    /** 'December 2026' */
    periodLabel: string;
    /** 'GST' | 'Non-GST' | 'GST + Non-GST' */
    typeLabel: string;
    /** File name without extension. */
    fileBase: string;
}

const CLASS_LABEL: Record<RegisterClass, string> = { gst: 'GST', non_gst: 'Non-GST', review: 'Needs review' };
const WALK_IN = 'Walk-in Customer';
const TAX_HEAD = ['Rate (%)', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total Tax'];
const TAX_WEIGHTS = [9, 21, 16, 16, 16, 17];

/** One block of [rate, taxable, cgst, sgst, igst, total tax] per GST rate on the document. */
const taxCells = (d: RegisterDoc): number[][] =>
    d.rows.map(r => [r.rate, r.taxable, r.cgst, r.sgst, r.igst, round2(r.cgst + r.sgst + r.igst)]);

const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

// ── Tables ──────────────────────────────────────────────────────────────────

/** GST B2B: the invoices sheet, then the credit notes sheet when there are any. */
export function b2bTables(reg: B2BRegister): RegisterTable[] {
    const t = reg.invoiceTotals;
    const tables: RegisterTable[] = [{
        name: 'B2B Invoices',
        // The invoice value repeats on each rate row of an invoice, as in the GSTR-1 template.
        head: ['GSTIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice Date', 'Invoice Value', 'Place Of Supply', ...TAX_HEAD, 'Type'],
        body: reg.invoices.flatMap(d => taxCells(d).map(tax =>
            [d.gstin, d.party, d.number, d.date, d.value, d.placeOfSupply, ...tax, CLASS_LABEL[d.taxClass]])),
        foot: ['', `TOTAL (${t.count} invoices)`, '', '', t.value, '', '', t.taxable, t.cgst, t.sgst, t.igst, t.totalTax, ''],
        dateColumns: [3],
        amountColumns: [4, ...range(7, 5)],
        weights: [31, 44, 24, 19, 21, 27, ...TAX_WEIGHTS, 14],
    }];
    if (reg.creditNotes.length) {
        const c = reg.creditTotals;
        tables.push({
            name: 'B2B Credit Notes',
            head: ['GSTIN of Recipient', 'Receiver Name', 'Note Number', 'Note Date', 'Original Invoice Number', 'Original Invoice Date', 'Note Value', 'Place Of Supply', ...TAX_HEAD, 'Type'],
            body: reg.creditNotes.flatMap(d => taxCells(d).map(tax =>
                [d.gstin, d.party, d.number, d.date, d.originalNumber ?? '', d.originalDate ?? '', d.value, d.placeOfSupply, ...tax, CLASS_LABEL[d.taxClass]])),
            foot: ['', `TOTAL (${c.count} credit notes)`, '', '', '', '', c.value, '', '', c.taxable, c.cgst, c.sgst, c.igst, c.totalTax, ''],
            dateColumns: [3, 5],
            amountColumns: [6, ...range(9, 5)],
            // Fifteen columns on one landscape page: the name gives way so the GSTIN stays on one line.
            weights: [31, 30, 22, 17, 21, 17, 19, 26, 9, 19, 14, 14, 14, 15, 13],
        });
    }
    return tables;
}

/** GST B2C Small: the summary sheet, the bills behind it, then credit notes when there are any. */
export function b2csTables(reg: B2csRegister): RegisterTable[] {
    const net = reg.netTotals;
    const tables: RegisterTable[] = [{
        name: 'B2C Small Summary',
        head: ['Place Of Supply', 'Rate (%)', 'Bills', 'Taxable Value (Sales)', 'Less: Credit Notes', 'Net Taxable Value', 'CGST', 'SGST', 'IGST', 'Total Tax'],
        body: reg.summary.map(r =>
            [r.placeOfSupply, r.rate, r.billCount, r.grossTaxable, r.creditTaxable, r.taxable, r.cgst, r.sgst, r.igst, r.totalTax]),
        foot: ['TOTAL', '', reg.billTotals.count, reg.billTotals.taxable, reg.creditTotals.taxable, net.taxable, net.cgst, net.sgst, net.igst, net.totalTax],
        dateColumns: [],
        amountColumns: range(3, 7),
        weights: [40, 14, 14, 32, 30, 30, 22, 22, 22, 24],
    }, {
        name: 'B2C Small Bills',
        head: ['Bill Number', 'Bill Date', 'Customer', 'Bill Value', ...TAX_HEAD, 'Type'],
        body: reg.bills.flatMap(d => taxCells(d).map(tax =>
            [d.number, d.date, d.party || WALK_IN, d.value, ...tax, CLASS_LABEL[d.taxClass]])),
        foot: [`TOTAL (${reg.billTotals.count} bills)`, '', '', reg.billTotals.value, '', reg.billTotals.taxable, reg.billTotals.cgst, reg.billTotals.sgst, reg.billTotals.igst, reg.billTotals.totalTax, ''],
        dateColumns: [1],
        amountColumns: [3, ...range(5, 5)],
        weights: [30, 22, 60, 26, ...TAX_WEIGHTS, 18],
    }];
    if (reg.creditNotes.length) {
        const c = reg.creditTotals;
        tables.push({
            name: 'B2C Small Credit Notes',
            head: ['Note Number', 'Note Date', 'Original Bill Number', 'Customer', 'Note Value', ...TAX_HEAD, 'Type'],
            body: reg.creditNotes.flatMap(d => taxCells(d).map(tax =>
                [d.number, d.date, d.originalNumber ?? '', d.party || WALK_IN, d.value, ...tax, CLASS_LABEL[d.taxClass]])),
            foot: [`TOTAL (${c.count} credit notes)`, '', '', '', c.value, '', c.taxable, c.cgst, c.sgst, c.igst, c.totalTax, ''],
            dateColumns: [1],
            amountColumns: [4, ...range(6, 5)],
            weights: [26, 20, 28, 50, 24, ...TAX_WEIGHTS, 18],
        });
    }
    return tables;
}

// ── Cell formatting shared by the writers ───────────────────────────────────

const metaLines = (meta: RegisterExportMeta): string[] => [
    meta.title,
    [meta.businessName, meta.gstin ? `GSTIN ${meta.gstin}` : ''].filter(Boolean).join('  ·  '),
    `${meta.periodLabel}  ·  ${meta.typeLabel}`,
].filter(Boolean);

/** A cell as text: dates as '05 Dec 2026', amounts with two decimals (grouped when `grouped`). */
function cellText(table: RegisterTable, col: number, value: RegisterCell, grouped: boolean): string {
    if (value === '') return '';
    if (table.dateColumns.includes(col)) return formatIsoDate(String(value));
    if (table.amountColumns.includes(col) && typeof value === 'number') return grouped ? fmtINR(value) : value.toFixed(2);
    return String(value);
}

// ── CSV ─────────────────────────────────────────────────────────────────────

// Same guard as the Payments / Sales Returns exports: typed text never runs as
// a formula, while negative amounts and phone numbers stay as they are.
const FORMULA_LIKE = /^[=@\t\r]|^[+-](?![\d\s.,;+-]*$)/;

export async function buildRegisterCsv(tables: RegisterTable[], meta: RegisterExportMeta): Promise<string> {
    const { default: Papa } = await import('papaparse');
    const rows: string[][] = metaLines(meta).map(line => [line]);
    for (const table of tables) {
        const line = (cells: RegisterCell[]) => cells.map((v, col) => cellText(table, col, v, false));
        rows.push([], [table.name], table.head, ...table.body.map(line), line(table.foot));
    }
    return Papa.unparse(rows, { escapeFormulae: FORMULA_LIKE });
}

// ── Excel ───────────────────────────────────────────────────────────────────

const AMOUNT_FORMAT = '#,##0.00';

function excelCell(table: RegisterTable, col: number, value: RegisterCell) {
    if (value === '') return '';
    if (table.dateColumns.includes(col)) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
        if (!m) return String(value);
        const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000;
        return { t: 'n', v: serial, z: 'dd mmm yyyy' };
    }
    if (table.amountColumns.includes(col) && typeof value === 'number') return { t: 'n', v: value, z: AMOUNT_FORMAT };
    return value;
}

export async function buildRegisterWorkbook(tables: RegisterTable[], meta: RegisterExportMeta) {
    const { utils } = await import('xlsx');
    const book = utils.book_new();
    for (const table of tables) {
        const line = (cells: RegisterCell[]) => cells.map((v, col) => excelCell(table, col, v));
        const sheet = utils.aoa_to_sheet([
            ...metaLines(meta).map(text => [text]),
            [],
            table.head,
            ...table.body.map(line),
            line(table.foot),
        ]);
        sheet['!cols'] = table.weights.map(w => ({ wch: Math.max(10, Math.round(w * 0.75)) }));
        utils.book_append_sheet(book, sheet, table.name.slice(0, 31));
    }
    return book;
}

// ── PDF ─────────────────────────────────────────────────────────────────────

const PDF_PAGE_WIDTH = 277;  // A4 landscape between 10 mm margins
const PDF_FONT_PT = 8;       // must match paymentsExport.textAsImage
const PDF_PADDING = 1.6;

export async function buildRegisterPdf(tables: RegisterTable[], meta: RegisterExportMeta) {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'), import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    const [title, ...sub] = metaLines(meta);
    doc.setFontSize(14);
    doc.text(title, 10, 13);
    doc.setFontSize(9);
    // Business names can be in Marathi / Hindi, which the built-in font cannot draw.
    sub.forEach((line, i) => {
        const y = 19 + i * 5;
        if (PDF_SAFE.test(line)) { doc.text(line, 10, y); return; }
        const image = textAsImage(line, PDF_PAGE_WIDTH);
        doc.addImage(image.data, 'PNG', 10, y - 3, image.width, image.height);
    });

    let startY = 19 + sub.length * 5 + 2;
    for (const table of tables) {
        const totalWeight = table.weights.reduce((s, w) => s + w, 0);
        const widths = table.weights.map(w => w / totalWeight * PDF_PAGE_WIDTH);
        const images = new Map<string, ReturnType<typeof textAsImage>>();
        const line = (cells: RegisterCell[]) => cells.map((v, col) => cellText(table, col, v, true));

        doc.setFontSize(10);
        doc.text(table.name, 10, startY + 3);
        autoTable(doc, {
            head: [table.head],
            body: table.body.map(line),
            foot: [line(table.foot)],
            startY: startY + 5,
            margin: { top: 10, right: 10, bottom: 12, left: 10 },
            showHead: 'everyPage',
            showFoot: 'lastPage',
            rowPageBreak: 'avoid',
            styles: { fontSize: PDF_FONT_PT, cellPadding: PDF_PADDING, overflow: 'linebreak', valign: 'top' },
            headStyles: { fillColor: [5, 150, 105], textColor: 255 },
            footStyles: { fillColor: [236, 253, 245], textColor: 20, fontStyle: 'bold' },
            columnStyles: Object.fromEntries(widths.map((cellWidth, i) => [
                i, { cellWidth, halign: table.amountColumns.includes(i) ? 'right' as const : 'left' as const },
            ])),
            didParseCell: data => {
                if (data.section !== 'body' && table.amountColumns.includes(data.column.index)) data.cell.styles.halign = 'right';
                const cell = data.cell.text.join('\n');
                if (data.section !== 'body' || PDF_SAFE.test(cell)) return;
                // Marathi / Hindi names: drawn by the browser so they don't come out garbled.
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
        const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 10;
        startY = finalY + 8;
        if (startY > 180) { doc.addPage(); startY = 10; }
    }

    const pages = doc.getNumberOfPages();
    for (let p = 1; p <= pages; p++) {
        doc.setPage(p);
        doc.setFontSize(8);
        doc.text(`Page ${p} of ${pages}`, 287, 204, { align: 'right' });
    }
    return doc;
}

// ── Print ───────────────────────────────────────────────────────────────────

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A self-contained A4 landscape page with the same tables, for the browser's print dialog. */
export function buildRegisterPrintHtml(tables: RegisterTable[], meta: RegisterExportMeta): string {
    const [title, ...sub] = metaLines(meta);
    const sections = tables.map(table => {
        const cls = (col: number) => (table.amountColumns.includes(col) ? ' class="r"' : '');
        const row = (cells: RegisterCell[], tag: 'td' | 'th') =>
            `<tr>${cells.map((v, col) => `<${tag}${cls(col)}>${esc(cellText(table, col, v, true))}</${tag}>`).join('')}</tr>`;
        return `<h2>${esc(table.name)}</h2>
<table>
  <thead><tr>${table.head.map((h, col) => `<th${cls(col)}>${esc(h)}</th>`).join('')}</tr></thead>
  <tbody>${table.body.map(cells => row(cells, 'td')).join('')}</tbody>
  <tfoot>${row(table.foot, 'th')}</tfoot>
</table>`;
    }).join('\n');

    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>${esc(meta.fileBase)}</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; margin: 0; font-size: 10px; }
  h1 { font-size: 16px; margin: 0 0 2px; }
  h2 { font-size: 12px; margin: 14px 0 4px; }
  .sub { font-size: 11px; color: #333; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #555; padding: 3px 5px; text-align: left; vertical-align: top; }
  thead th { background: #e7f5ee; }
  tfoot th { background: #f3f3f3; }
  .r { text-align: right; white-space: nowrap; }
</style></head><body>
<h1>${esc(title)}</h1>
${sub.map(line => `<div class="sub">${esc(line)}</div>`).join('\n')}
${sections}
</body></html>`;
}

// ── Download ────────────────────────────────────────────────────────────────

function downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadRegister(format: RegisterExportFormat, tables: RegisterTable[], meta: RegisterExportMeta) {
    if (format === 'pdf') {
        (await buildRegisterPdf(tables, meta)).save(`${meta.fileBase}.pdf`);
    } else if (format === 'excel') {
        const { writeFile } = await import('xlsx');
        writeFile(await buildRegisterWorkbook(tables, meta), `${meta.fileBase}.xlsx`);
    } else {
        // The BOM makes Excel read the file as UTF-8 (Marathi / Hindi names).
        downloadBlob(new Blob(['﻿' + await buildRegisterCsv(tables, meta)], { type: 'text/csv;charset=utf-8;' }), `${meta.fileBase}.csv`);
    }
}
