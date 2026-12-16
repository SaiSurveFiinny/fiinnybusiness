/**
 * Stock Statement — the stock on hand, grouped tax-wise (by GST %) or
 * supplier-wise. Pure: no Firestore, no React.
 *
 * Quantities and values follow the Stock Report (StockReportPage) and the
 * Product Master, so the screens agree:
 *   • a product's stock is the sum of its inventoryBatches quantities; a
 *     product with no batch records uses its own loosePieces + boxes × box size;
 *   • a batch is valued at its purchaseRate (the product's purchase price when
 *     the batch has none saved). Purchase rates are before GST, so the GST on
 *     the stock is worked out on top of that value at the product's GST %.
 */
import { round2 } from './gstCalculator';
import { productGstRate } from './gstr1';
import { formatIsoDate, partyKey } from './billFilters';
import type { RegisterTable } from './gstRegisterExport';

// ── Shapes ──────────────────────────────────────────────────────────────────

/** A products document, as far as the statement reads it. */
export interface StatementProduct {
    name?: unknown;
    type?: unknown;
    mfgCompany?: unknown;
    gstPct?: unknown;
    purchasePrice?: unknown;
    loosePieces?: unknown;
    quantity?: unknown;
    boxCapacity?: unknown;
    unit?: unknown;
    baseUnit?: unknown;
    deleted?: unknown;
}

/** An inventoryBatches document, as far as the statement reads it. */
export interface StatementBatch {
    productId?: unknown;
    batchNumber?: unknown;
    expiryDate?: unknown;
    quantity?: unknown;
    purchaseRate?: unknown;
    supplier?: unknown;
    unit?: unknown;
}

export interface StatementSource<T> { id: string; data: T }

/** One batch of one product (or the whole product when it has no batch records). */
export interface StockLine {
    key: string;
    productId: string;
    productName: string;
    category: string;
    manufacturer: string;
    /** '' when the stock is not batch-tracked. */
    batchNumber: string;
    expiryDate: string;
    /** Supplier name as saved on the batch; '' when none was recorded. */
    supplier: string;
    unit: string;
    qty: number;
    /** Purchase rate per unit, before GST. */
    rate: number;
    /** qty × rate, before GST. */
    value: number;
    /** The product's GST %; null when the product has none set. */
    gstRate: number | null;
    gst: number;
    valueWithGst: number;
    /** In stock, but no purchase rate is saved, so its value shows as 0. */
    rateMissing: boolean;
}

export interface StockTotals {
    products: number;
    batches: number;
    qty: number;
    value: number;
    gst: number;
    valueWithGst: number;
}

/** A product inside a group, with its batches added up. */
export interface StockProductRow {
    productId: string;
    productName: string;
    category: string;
    unit: string;
    gstRate: number | null;
    batches: number;
    qty: number;
    /** Average purchase rate of the stock on hand (value ÷ qty). */
    rate: number;
    value: number;
    gst: number;
    valueWithGst: number;
}

export interface StockGroup extends StockTotals {
    /** Stable key: the rate ('5', 'none') or the normalised supplier name ('' = none). */
    key: string;
    /** GST % of a tax-wise group; null for "GST % not set". Undefined on supplier groups. */
    rate?: number | null;
    /** Supplier name of a supplier-wise group; '' for stock with no supplier recorded. */
    supplier?: string;
    lines: StockLine[];
    productRows: StockProductRow[];
}

export interface StockStatement {
    lines: StockLine[];
    totals: StockTotals;
    /** Lines in stock whose value is 0 only because no purchase rate is saved. */
    rateMissing: StockLine[];
}

export type StockView = 'tax' | 'supplier';

// ── Helpers ─────────────────────────────────────────────────────────────────

const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const has = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
/** Quantities can be fractional (kg, litre); keep three decimals, drop float noise. */
const roundQty = (n: number) => Math.round(n * 1000) / 1000;

function line(
    key: string, productId: string, p: StatementProduct, qty: number, rate: number,
    batch: { batchNumber: string; expiryDate: string; supplier: string; unit: string },
): StockLine {
    const gstRate = productGstRate(p.gstPct);
    const value = round2(qty * rate);
    const gst = round2(value * (gstRate ?? 0) / 100);
    return {
        key,
        productId,
        productName: text(p.name) || '—',
        category: text(p.type),
        manufacturer: text(p.mfgCompany),
        batchNumber: batch.batchNumber,
        expiryDate: batch.expiryDate,
        supplier: batch.supplier,
        unit: batch.unit || text(p.baseUnit) || text(p.unit),
        qty: roundQty(qty),
        rate: round2(rate),
        value,
        gstRate,
        gst,
        valueWithGst: round2(value + gst),
        rateMissing: qty > 0 && !(rate > 0),
    };
}

/** A batch expiry for display: '30 Jun 2027' for a saved date, the text as typed otherwise, '' when none. */
export const formatExpiry = (raw: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(raw) ? formatIsoDate(raw) : raw);

// ── Build ───────────────────────────────────────────────────────────────────

/**
 * Every stock line of every live product. Batches of a product that no longer
 * exists (or was deleted) are left out, as on the Stock Report.
 */
export function buildStockStatement(
    products: StatementSource<StatementProduct>[],
    batches: StatementSource<StatementBatch>[],
): StockStatement {
    const byProduct = new Map<string, StatementSource<StatementBatch>[]>();
    for (const b of batches) {
        const productId = text(b.data.productId);
        if (!productId) continue;
        const list = byProduct.get(productId);
        if (list) list.push(b); else byProduct.set(productId, [b]);
    }

    const lines: StockLine[] = [];
    for (const { id, data: p } of products) {
        if (p.deleted === true) continue;
        const own = byProduct.get(id);
        if (own?.length) {
            for (const b of own) {
                // Same fallback as the Stock Report: the batch's own rate, else the product's.
                const rate = has(b.data.purchaseRate) ? num(b.data.purchaseRate) : num(p.purchasePrice);
                lines.push(line(`b:${b.id}`, id, p, num(b.data.quantity), rate, {
                    batchNumber: text(b.data.batchNumber),
                    expiryDate: text(b.data.expiryDate),
                    supplier: text(b.data.supplier).replace(/\s+/g, ' '),
                    unit: text(b.data.unit),
                }));
            }
        } else {
            // Not batch-tracked yet: the product's own stock (loose pieces + boxes × box size).
            const boxSize = has(p.boxCapacity) ? num(p.boxCapacity) : 1;
            const qty = num(p.loosePieces) + num(p.quantity) * boxSize;
            lines.push(line(`p:${id}`, id, p, qty, num(p.purchasePrice), { batchNumber: '', expiryDate: '', supplier: '', unit: '' }));
        }
    }

    lines.sort((a, b) => a.productName.localeCompare(b.productName) || a.batchNumber.localeCompare(b.batchNumber, undefined, { numeric: true }));
    return { lines, totals: stockTotals(lines), rateMissing: lines.filter(l => l.rateMissing) };
}

export function stockTotals(lines: StockLine[]): StockTotals {
    const products = new Set<string>();
    let batches = 0, qty = 0, value = 0, gst = 0;
    for (const l of lines) {
        products.add(l.productId);
        if (l.key.startsWith('b:')) batches += 1;
        qty += l.qty;
        value += l.value;
        gst += l.gst;
    }
    return { products: products.size, batches, qty: roundQty(qty), value: round2(value), gst: round2(gst), valueWithGst: round2(value + gst) };
}

// ── Filter ──────────────────────────────────────────────────────────────────

export interface StockFilter {
    /** Matches product, category, manufacturer, batch number or supplier. */
    search?: string;
    /** Also list lines with no stock left (off by default). */
    includeZero?: boolean;
}

export function filterStockLines(lines: StockLine[], filter: StockFilter = {}): StockLine[] {
    const q = (filter.search ?? '').trim().toLowerCase();
    return lines.filter(l => {
        if (!filter.includeZero && l.qty === 0) return false;
        if (!q) return true;
        return [l.productName, l.category, l.manufacturer, l.batchNumber, l.supplier].some(v => v.toLowerCase().includes(q));
    });
}

// ── Group ───────────────────────────────────────────────────────────────────

function productRows(lines: StockLine[]): StockProductRow[] {
    const rows = new Map<string, StockProductRow>();
    const merged = new Set<string>();
    for (const l of lines) {
        const isBatch = l.key.startsWith('b:');
        const row = rows.get(l.productId);
        if (row) {
            merged.add(l.productId);
            if (isBatch) row.batches += 1;
            row.qty = roundQty(row.qty + l.qty);
            row.value = round2(row.value + l.value);
            row.gst = round2(row.gst + l.gst);
            row.valueWithGst = round2(row.value + row.gst);
            row.unit ||= l.unit;
        } else {
            rows.set(l.productId, {
                productId: l.productId, productName: l.productName, category: l.category, unit: l.unit, gstRate: l.gstRate,
                batches: isBatch ? 1 : 0, qty: l.qty, rate: l.rate, value: l.value, gst: l.gst, valueWithGst: l.valueWithGst,
            });
        }
    }
    // Several batches at different rates: show the average rate of the stock on hand.
    for (const id of merged) {
        const row = rows.get(id)!;
        row.rate = row.qty ? round2(row.value / row.qty) : 0;
    }
    return [...rows.values()].sort((a, b) => a.productName.localeCompare(b.productName));
}

function group(key: string, lines: StockLine[], extra: Pick<StockGroup, 'rate' | 'supplier'>): StockGroup {
    return { key, ...extra, lines, productRows: productRows(lines), ...stockTotals(lines) };
}

/** One group per GST %, lowest first; products with no GST % set come last. */
export function groupStockByTax(lines: StockLine[]): StockGroup[] {
    const byRate = new Map<string, StockLine[]>();
    for (const l of lines) {
        const key = l.gstRate === null ? 'none' : String(l.gstRate);
        const list = byRate.get(key);
        if (list) list.push(l); else byRate.set(key, [l]);
    }
    return [...byRate.entries()]
        .map(([key, list]) => group(key, list, { rate: key === 'none' ? null : Number(key) }))
        .sort((a, b) => (a.rate ?? Infinity) - (b.rate ?? Infinity));
}

/** One group per supplier, A to Z; stock with no supplier recorded comes last. */
export function groupStockBySupplier(lines: StockLine[]): StockGroup[] {
    const bySupplier = new Map<string, { name: string; lines: StockLine[] }>();
    for (const l of lines) {
        const key = partyKey(l.supplier);
        const entry = bySupplier.get(key);
        if (entry) entry.lines.push(l); else bySupplier.set(key, { name: l.supplier, lines: [l] });
    }
    return [...bySupplier.entries()]
        .map(([key, entry]) => group(key, entry.lines, { supplier: entry.name }))
        .sort((a, b) => (a.key === '' ? 1 : b.key === '' ? -1 : (a.supplier ?? '').localeCompare(b.supplier ?? '')));
}

// ── Export tables (PDF / Excel / CSV / print share gstRegisterExport's writers) ──

const NO_RATE = 'GST % not set';
const NO_SUPPLIER = 'No supplier recorded';
const rateLabel = (rate: number | null | undefined) => (rate === null || rate === undefined ? NO_RATE : `${rate}%`);

/** Summary sheet and detail sheet for the chosen view. Headings are English on purpose (files for the accountant). */
export function stockStatementTables(view: StockView, groups: StockGroup[], totals: StockTotals): RegisterTable[] {
    if (view === 'tax') {
        return [{
            name: 'Tax-wise Summary',
            head: ['GST Rate', 'Products', 'Quantity', 'Stock Value', 'GST', 'Value incl. GST'],
            body: groups.map(g => [rateLabel(g.rate), g.products, g.qty, g.value, g.gst, g.valueWithGst]),
            foot: ['TOTAL', totals.products, totals.qty, totals.value, totals.gst, totals.valueWithGst],
            dateColumns: [],
            amountColumns: [3, 4, 5],
            weights: [30, 18, 22, 30, 26, 30],
        }, {
            name: 'Tax-wise Stock',
            head: ['GST Rate', 'Product', 'Category', 'Unit', 'Batches', 'Quantity', 'Purchase Rate', 'Stock Value', 'GST', 'Value incl. GST'],
            body: groups.flatMap(g => g.productRows.map(r =>
                [rateLabel(g.rate), r.productName, r.category, r.unit, r.batches, r.qty, r.rate, r.value, r.gst, r.valueWithGst])),
            foot: [`TOTAL (${totals.products} products)`, '', '', '', '', totals.qty, '', totals.value, totals.gst, totals.valueWithGst],
            dateColumns: [],
            amountColumns: [6, 7, 8, 9],
            weights: [20, 60, 26, 12, 13, 18, 22, 26, 22, 26],
        }];
    }
    return [{
        name: 'Supplier-wise Summary',
        head: ['Supplier', 'Products', 'Batches', 'Quantity', 'Stock Value', 'GST', 'Value incl. GST'],
        body: groups.map(g => [g.supplier || NO_SUPPLIER, g.products, g.batches, g.qty, g.value, g.gst, g.valueWithGst]),
        foot: ['TOTAL', totals.products, totals.batches, totals.qty, totals.value, totals.gst, totals.valueWithGst],
        dateColumns: [],
        amountColumns: [4, 5, 6],
        weights: [60, 16, 16, 20, 28, 24, 28],
    }, {
        name: 'Supplier-wise Stock',
        head: ['Supplier', 'Product', 'Batch No', 'Expiry', 'Unit', 'Quantity', 'Purchase Rate', 'GST %', 'Stock Value', 'GST', 'Value incl. GST'],
        body: groups.flatMap(g => g.lines.map(l =>
            [g.supplier || NO_SUPPLIER, l.productName, l.batchNumber, formatExpiry(l.expiryDate), l.unit, l.qty, l.rate, l.gstRate === null ? '' : l.gstRate, l.value, l.gst, l.valueWithGst])),
        foot: [`TOTAL (${totals.products} products)`, '', '', '', '', totals.qty, '', '', totals.value, totals.gst, totals.valueWithGst],
        dateColumns: [],
        amountColumns: [6, 8, 9, 10],
        weights: [40, 52, 22, 20, 11, 16, 20, 11, 24, 20, 24],
    }];
}
