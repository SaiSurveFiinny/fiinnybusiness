/**
 * PDF / Excel writers for Inventory → Product Master.
 *
 * Callers pass the products exactly as the table shows them (same column
 * filters, product search and sort — RateSheetPage's `visibleProducts`) and the
 * columns to include, in on-screen order. Nothing here filters, sorts or
 * recalculates.
 *
 * CSV is not here on purpose: the Product Master CSV is also the Upload CSV
 * import format, so it keeps its own fixed layout in RateSheetPage.
 *
 * Libraries load only when an export is run.
 */
import { fmtINR } from './gstCalculator';
import { PDF_SAFE, textAsImage } from './paymentsExport';

export type ProductExportFormat = 'pdf' | 'excel';

/** One product as the table displays it. */
export interface ProductExportRow {
    name: string;
    sku: string;
    hsnCode: string;
    category: string;
    manufacturer: string;
    batchNumber: string;
    unitSize: number | null;   // null when the product has no size
    unit: string;
    gstPct: number;
    mrp: number;
    purchaseRate: number;
    retailPrice: number;
    salesRate: number;
    stock: number;             // same derived value as the table's Stock column
    lowStock: boolean;         // the table's LOW badge
}

export type ProductExportColumn =
    | 'sr' | 'name' | 'sku' | 'hsnCode' | 'category' | 'mfg' | 'batchNumber'
    | 'size' | 'unit' | 'gst' | 'mrp' | 'purchase' | 'retail' | 'sales' | 'stock';

export interface ProductExportContext {
    /** Active filters / search, already worded for people ("Category = Seeds"). */
    filters: string[];
    /** Active sort, worded for people, or null. */
    sort: string | null;
}

type Kind = 'text' | 'int' | 'qty' | 'pct' | 'money';
type Value = string | number | null;

interface ColumnDef {
    header: string;
    kind: Kind;
    pdfWidth: number;      // mm, before stretching the flexible columns
    flex?: boolean;        // takes a share of any spare page width
    xlsWidth: number;      // characters
    value: (r: ProductExportRow, index: number) => Value;
}

export const PRODUCT_EXPORT_COLUMNS: Record<ProductExportColumn, ColumnDef> = {
    sr:          { header: '#',            kind: 'int',   pdfWidth: 8,  xlsWidth: 6,  value: (_, i) => i + 1 },
    name:        { header: 'Product Name', kind: 'text',  pdfWidth: 43, xlsWidth: 36, flex: true, value: r => r.name },
    sku:         { header: 'SKU',          kind: 'text',  pdfWidth: 18, xlsWidth: 14, value: r => r.sku },
    hsnCode:     { header: 'HSN Code',     kind: 'text',  pdfWidth: 14, xlsWidth: 11, value: r => r.hsnCode },
    category:    { header: 'Category',     kind: 'text',  pdfWidth: 20, xlsWidth: 18, flex: true, value: r => r.category },
    mfg:         { header: 'Manufacturer', kind: 'text',  pdfWidth: 30, xlsWidth: 28, flex: true, value: r => r.manufacturer },
    batchNumber: { header: 'Batch No.',    kind: 'text',  pdfWidth: 18, xlsWidth: 14, value: r => r.batchNumber },
    size:        { header: 'Size',         kind: 'qty',   pdfWidth: 12, xlsWidth: 8,  value: r => r.unitSize },
    unit:        { header: 'Unit',         kind: 'text',  pdfWidth: 12, xlsWidth: 8,  value: r => r.unit },
    gst:         { header: 'GST %',        kind: 'pct',   pdfWidth: 12, xlsWidth: 8,  value: r => r.gstPct },
    mrp:         { header: 'MRP',          kind: 'money', pdfWidth: 19, xlsWidth: 13, value: r => r.mrp },
    purchase:    { header: 'Purch Rate',   kind: 'money', pdfWidth: 19, xlsWidth: 13, value: r => r.purchaseRate },
    retail:      { header: 'Retail Price', kind: 'money', pdfWidth: 19, xlsWidth: 13, value: r => r.retailPrice },
    sales:       { header: 'Sales Rate',   kind: 'money', pdfWidth: 19, xlsWidth: 13, value: r => r.salesRate },
    stock:       { header: 'Stock',        kind: 'qty',   pdfWidth: 14, xlsWidth: 10, value: r => r.stock },
};

const isNumeric = (k: Kind) => k !== 'text';
const stamp = () => new Date().toISOString().slice(0, 10);
const fileName = (ext: string) => `product_master_${stamp()}.${ext}`;
const displayDate = (d: Date) => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

// ─── Excel ────────────────────────────────────────────────────────────────────

const INR_FORMAT = '"₹"#,##0.00';

function excelCell(kind: Kind, v: Value) {
    if (v === null || v === '') return null;                 // blank cell
    if (kind === 'text') return String(v);                    // stays text: keeps HSN/SKU leading zeros
    const n = Number(v);
    if (!Number.isFinite(n)) return String(v);
    switch (kind) {
        case 'money': return { t: 'n', v: n, z: INR_FORMAT };
        case 'pct':   return { t: 'n', v: n, z: Number.isInteger(n) ? '0"%"' : '0.##"%"' }; // 18 → "18%"
        case 'int':   return { t: 'n', v: n, z: '0' };
        default:      return { t: 'n', v: n };                // size / stock: as entered
    }
}

export async function buildProductMasterWorkbook(rows: ProductExportRow[], columns: ProductExportColumn[]) {
    const { utils } = await import('xlsx'); // named, so the shared bundle stays trimmed
    const defs = columns.map(c => PRODUCT_EXPORT_COLUMNS[c]);
    const sheet = utils.aoa_to_sheet([
        defs.map(d => d.header),
        ...rows.map((r, i) => defs.map(d => excelCell(d.kind, d.value(r, i)))),
    ]);
    sheet['!cols'] = defs.map(d => ({ wch: d.xlsWidth }));
    sheet['!autofilter'] = { ref: utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: defs.length - 1 } }) };
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, 'Product Master');
    return book;
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

const PAGE_W = 297;           // A4 landscape, mm
const MARGIN = 10;
const USABLE_W = PAGE_W - 2 * MARGIN;
const PDF_FONT_PT = 8;        // must match paymentsExport.textAsImage
const PDF_PADDING = 1.8;

/** Column widths that fill the page: spare (or missing) width goes to the flexible columns. */
export function pdfColumnWidths(columns: ProductExportColumn[]): number[] {
    const defs = columns.map(c => PRODUCT_EXPORT_COLUMNS[c]);
    const base = defs.reduce((s, d) => s + d.pdfWidth, 0);
    const flexBase = defs.reduce((s, d) => s + (d.flex ? d.pdfWidth : 0), 0);
    const spare = USABLE_W - base;
    if (flexBase === 0) return defs.map(d => d.pdfWidth * (USABLE_W / base));
    return defs.map(d => (d.flex ? d.pdfWidth + spare * (d.pdfWidth / flexBase) : d.pdfWidth));
}

function pdfText(kind: Kind, v: Value): string {
    if (v === null || v === '') return '—';
    if (kind === 'money') return fmtINR(Number(v) || 0);
    if (kind === 'pct') return `${v}%`;
    return String(v);
}

export async function buildProductMasterPdf(
    rows: ProductExportRow[],
    columns: ProductExportColumn[],
    context: ProductExportContext,
) {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'), import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
    const defs = columns.map(c => PRODUCT_EXPORT_COLUMNS[c]);
    const widths = pdfColumnWidths(columns);
    const stockCol = columns.indexOf('stock');

    // ── Title block ──
    doc.setFontSize(14);
    doc.text('Product Master', MARGIN, 13);
    doc.setFontSize(9);
    const lowCount = rows.filter(r => r.lowStock).length;
    const lines = [
        `${rows.length} product${rows.length === 1 ? '' : 's'} · Generated ${displayDate(new Date())}`
            + (stockCol >= 0 && lowCount > 0 ? ` · Stock in red is low stock (${lowCount})` : ''),
        `Filters: ${context.filters.length ? context.filters.join('; ') : 'None (all products)'}`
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

    // ── Table ──
    const images = new Map<string, ReturnType<typeof textAsImage>>();
    autoTable(doc, {
        head: [defs.map(d => (d.kind === 'money' ? `${d.header} (Rs.)` : d.header))],
        body: rows.map((r, i) => defs.map(d => pdfText(d.kind, d.value(r, i)))),
        startY: y + 1,
        margin: { top: MARGIN, right: MARGIN, bottom: 12, left: MARGIN },
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        styles: { fontSize: PDF_FONT_PT, cellPadding: PDF_PADDING, overflow: 'linebreak', valign: 'top' },
        headStyles: { fillColor: [5, 150, 105], textColor: 255, valign: 'middle' },
        alternateRowStyles: { fillColor: [245, 247, 246] },
        columnStyles: Object.fromEntries(widths.map((cellWidth, i) => [
            i, { cellWidth, halign: isNumeric(defs[i].kind) ? 'right' as const : 'left' as const },
        ])),
        didParseCell: data => {
            const numeric = isNumeric(defs[data.column.index].kind);
            // columnStyles don't reach the heading row; keep number headings over their figures.
            if (data.section === 'head' && numeric) data.cell.styles.halign = 'right';
            if (data.section !== 'body') return;
            if (data.column.index === stockCol && rows[data.row.index]?.lowStock) {
                data.cell.styles.textColor = [220, 38, 38];
                data.cell.styles.fontStyle = 'bold';
            }
            const text = data.cell.text.join('\n');
            if (PDF_SAFE.test(text)) return;
            // Marathi / Hindi product or company names: drawn by the browser.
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

export async function downloadProductMaster(
    format: ProductExportFormat,
    rows: ProductExportRow[],
    columns: ProductExportColumn[],
    context: ProductExportContext,
) {
    if (format === 'pdf') {
        (await buildProductMasterPdf(rows, columns, context)).save(fileName('pdf'));
    } else {
        const { writeFile } = await import('xlsx');
        writeFile(await buildProductMasterWorkbook(rows, columns), fileName('xlsx'));
    }
}
