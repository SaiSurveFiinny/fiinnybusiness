/**
 * Inventory → Stock Movement History: how a stored stockMovements document is
 * read for display. Pure functions only. Nothing here writes, and nothing
 * changes what is stored.
 *
 * Who writes the documents (one per batch, or per product for non-batch stock):
 *   purchase      Purchase Invoice   qtyIn > 0              (inventoryPosting)
 *   purchase      Purchase Return    qtyIn < 0, purchaseReturn: true (supplierDebitNoteService)
 *   sale_pos      POS Billing        qtyOut > 0             (POSPage)
 *   sale_b2b      B2B Invoice        qtyOut > 0             (B2BInvoicePage)
 *   sales_return  Sales Return       qtyIn > 0, CN-xxxx     (ReturnsPage: POS)
 *   sales_return  B2B Sales Return   qtyIn > 0, B2B-CN-xxxx (b2bSalesReturnService)
 */
import { erpRecordDate } from './dateRanges';

export interface StockMovementRecord {
    id: string;
    productId?: string;
    productName?: string;
    batchNumber?: string;
    qtyIn?: number;
    qtyOut?: number;
    remainingBatchQty?: number | null;
    remainingStock?: number | null;
    type?: string;
    sourceType?: string;
    sourceId?: string;
    sourceNumber?: string;
    supplierName?: string;
    purchaseReturn?: boolean;
    date?: string;
    createdAt?: unknown;
}

/** What the linked `returns` document adds to a sales-return movement. */
export interface ReturnLink {
    channel?: string;             // 'b2c' (POS) | 'b2b'
    originalOrderNumber?: string; // the invoice the goods came back against
}

export type MovementKind = 'purchase' | 'purchase_return' | 'sale_pos' | 'sale_b2b' | 'return_pos' | 'return_b2b' | 'other';
export type MovementFilter = 'all' | 'purchase' | 'sale_pos' | 'sale_b2b' | 'sales_return';

export const KIND_META: Record<MovementKind, { label: string; color: string; bg: string }> = {
    purchase:        { label: 'Purchase',        color: '#10b981', bg: 'hsla(152,60%,40%,0.1)' },
    purchase_return: { label: 'Purchase Return', color: '#d97706', bg: 'hsla(38,92%,50%,0.12)' },
    sale_pos:        { label: 'POS Sale',        color: '#3b82f6', bg: 'hsla(217,91%,60%,0.1)' },
    sale_b2b:        { label: 'B2B Sale',        color: '#8b5cf6', bg: 'hsla(263,70%,60%,0.1)' },
    return_pos:      { label: 'POS Return',      color: '#0d9488', bg: 'hsla(174,84%,32%,0.12)' },
    return_b2b:      { label: 'B2B Return',      color: '#0891b2', bg: 'hsla(189,94%,43%,0.12)' },
    other:           { label: 'Other',           color: 'var(--text-secondary)', bg: 'transparent' },
};

export const MOVEMENT_FILTERS: { value: MovementFilter; label: string; title?: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'purchase', label: 'Purchase', title: 'Purchase invoices, and goods returned to suppliers' },
    { value: 'sale_pos', label: 'POS Sale' },
    { value: 'sale_b2b', label: 'B2B Sale' },
    { value: 'sales_return', label: 'Sales Return', title: 'Goods customers returned (POS and B2B credit notes)' },
];

const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

export function movementKind(m: StockMovementRecord, link?: ReturnLink): MovementKind {
    switch (m.type) {
        case 'sale_pos': return 'sale_pos';
        case 'sale_b2b': return 'sale_b2b';
        case 'sales_return': {
            const b2b = link?.channel === 'b2b'
                || /\bb2b\b/i.test(m.sourceType || '')
                || /^b2b-/i.test(m.sourceNumber || '');
            return b2b ? 'return_b2b' : 'return_pos';
        }
        case 'purchase':
            return m.purchaseReturn || num(m.qtyIn) < 0 || m.sourceType === 'Purchase Return' ? 'purchase_return' : 'purchase';
        default: return 'other';
    }
}

/**
 * Units in and out, read from the stored figures rather than from the type.
 * A supplier return is stored as a negative qtyIn, so it shows as stock out.
 */
export function movementQty(m: StockMovementRecord): { in: number; out: number } {
    const qtyIn = num(m.qtyIn);
    return { in: Math.max(0, qtyIn), out: Math.max(0, num(m.qtyOut)) + Math.max(0, -qtyIn) };
}

/**
 * The business day (IST) the stock moved. B2B invoices and debit notes store
 * their document date, which is kept. The other writers store the UTC date
 * of the moment they posted, which is the previous day between 00:00 and
 * 05:30 IST, so their server timestamp is read in IST instead. The stored
 * date is the fallback, for example while a write is still pending.
 */
export function movementBusinessDate(m: StockMovementRecord): string {
    const stored = typeof m.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? m.date : '';
    const documentDated = m.type === 'sale_b2b' || (m.type === 'purchase' && (m.purchaseReturn || num(m.qtyIn) < 0));
    if (documentDated && stored) return stored;
    return (m.createdAt ? erpRecordDate(m.createdAt) : null) ?? stored;
}

const createdMillis = (v: unknown): number => {
    if (v && typeof v === 'object' && 'toMillis' in v && typeof (v as { toMillis: unknown }).toMillis === 'function') {
        return (v as { toMillis: () => number }).toMillis();
    }
    return 0;
};

export interface MovementRow {
    m: StockMovementRecord;
    kind: MovementKind;
    label: string;
    date: string;            // business day 'YYYY-MM-DD', '' when unknown
    qtyIn: number;
    qtyOut: number;
    originalInvoice: string; // sales returns: the invoice returned against, '' otherwise
    createdMs: number;
}

/** Newest business day first; same day: newest posting first. */
export function compareMovementRows(a: MovementRow, b: MovementRow): number {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    if (a.createdMs !== b.createdMs) return b.createdMs - a.createdMs;
    return a.m.id < b.m.id ? 1 : a.m.id > b.m.id ? -1 : 0;
}

export function buildMovementRows(movements: StockMovementRecord[], links: ReadonlyMap<string, ReturnLink> = new Map()): MovementRow[] {
    return movements.map(m => {
        const link = m.type === 'sales_return' && m.sourceId ? links.get(m.sourceId) : undefined;
        const kind = movementKind(m, link);
        const q = movementQty(m);
        return {
            m, kind, label: KIND_META[kind].label,
            date: movementBusinessDate(m),
            qtyIn: q.in, qtyOut: q.out,
            originalInvoice: link?.originalOrderNumber?.trim() || '',
            createdMs: createdMillis(m.createdAt),
        };
    }).sort(compareMovementRows);
}

export function matchesMovementFilter(kind: MovementKind, filter: MovementFilter): boolean {
    switch (filter) {
        case 'all': return true;
        case 'purchase': return kind === 'purchase' || kind === 'purchase_return';
        case 'sales_return': return kind === 'return_pos' || kind === 'return_b2b';
        default: return kind === filter;
    }
}

const FILTER_WORDS: Partial<Record<MovementKind, string>> = {
    purchase: 'purchase stock in',
    purchase_return: 'purchase return supplier return debit note',
    sale_pos: 'pos sale sales',
    sale_b2b: 'b2b sale sales invoice',
    return_pos: 'sales return pos return credit note',
    return_b2b: 'sales return b2b return credit note',
};

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const compact = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Case- and whitespace-insensitive. Every word must match somewhere: product,
 * batch, invoice / credit-note number, the invoice a return was made against,
 * source, supplier or movement type. Numbers also match without their
 * punctuation ("b2bcn0016" finds "B2B-CN-0016").
 */
export function matchesMovementSearch(row: MovementRow, search: string): boolean {
    const q = normalize(search);
    if (!q) return true;
    const { m } = row;
    const hay = normalize([
        m.productName, m.batchNumber, m.sourceNumber, m.sourceType, m.supplierName,
        row.originalInvoice, row.label, FILTER_WORDS[row.kind], m.type,
    ].filter(Boolean).join(' | '));
    const hayCompact = compact(hay);
    return q.split(' ').every(word => {
        if (hay.includes(word)) return true;
        const w = compact(word);
        return w !== '' && hayCompact.includes(w);
    });
}

export interface MovementSelection {
    search: string;
    filter: MovementFilter;
    from: string; // 'YYYY-MM-DD' or ''
    to: string;   // 'YYYY-MM-DD' or ''
}

/** Inclusive day range; a reversed range is read the right way round. */
export function normalizeDayRange(from: string, to: string): { from: string; to: string } {
    return from && to && from > to ? { from: to, to: from } : { from, to };
}

export function inDayRange(date: string, from: string, to: string): boolean {
    if (!from && !to) return true;
    if (!date) return false; // no business date: can't be placed inside a range
    return (!from || date >= from) && (!to || date <= to);
}

/** Rows matching search + dates, before the type filter (for the pill counts). */
export function selectMovementRowsIgnoringType(rows: MovementRow[], sel: MovementSelection): MovementRow[] {
    const { from, to } = normalizeDayRange(sel.from, sel.to);
    return rows.filter(r => inDayRange(r.date, from, to) && matchesMovementSearch(r, sel.search));
}

export function selectMovementRows(rows: MovementRow[], sel: MovementSelection): MovementRow[] {
    return selectMovementRowsIgnoringType(rows, sel).filter(r => matchesMovementFilter(r.kind, sel.filter));
}

export function countByFilter(rows: MovementRow[]): Record<MovementFilter, number> {
    const counts: Record<MovementFilter, number> = { all: rows.length, purchase: 0, sale_pos: 0, sale_b2b: 0, sales_return: 0 };
    for (const r of rows) {
        for (const f of ['purchase', 'sale_pos', 'sale_b2b', 'sales_return'] as const) {
            if (matchesMovementFilter(r.kind, f)) counts[f]++;
        }
    }
    return counts;
}

export interface MovementSummary {
    count: number;
    purchasedIn: number;      // purchase invoices
    supplierReturned: number; // goods sent back to suppliers
    purchasesNet: number;     // purchasedIn − supplierReturned
    returnedIn: number;       // customer returns, POS + B2B
    returnedPos: number;
    returnedB2b: number;
    creditNotes: number;      // distinct returns: one credit note may restock several lines
    soldOut: number;          // POS + B2B sales
    soldPos: number;
    soldB2b: number;
    otherIn: number;
    otherOut: number;
    net: number;              // every unit in − every unit out
}

export function summarizeMovements(rows: MovementRow[]): MovementSummary {
    const s: MovementSummary = {
        count: rows.length, purchasedIn: 0, supplierReturned: 0, purchasesNet: 0, returnedIn: 0, returnedPos: 0,
        returnedB2b: 0, creditNotes: 0, soldOut: 0, soldPos: 0, soldB2b: 0, otherIn: 0, otherOut: 0, net: 0,
    };
    const returns = new Set<string>();
    for (const r of rows) {
        switch (r.kind) {
            case 'purchase': s.purchasedIn += r.qtyIn; s.supplierReturned += r.qtyOut; break;
            case 'purchase_return': s.supplierReturned += r.qtyOut; s.purchasedIn += r.qtyIn; break;
            case 'sale_pos': s.soldPos += r.qtyOut; s.otherIn += r.qtyIn; break;
            case 'sale_b2b': s.soldB2b += r.qtyOut; s.otherIn += r.qtyIn; break;
            case 'return_pos':
            case 'return_b2b':
                if (r.kind === 'return_pos') s.returnedPos += r.qtyIn; else s.returnedB2b += r.qtyIn;
                s.otherOut += r.qtyOut;
                returns.add(r.m.sourceId || r.m.sourceNumber || r.m.id);
                break;
            default: s.otherIn += r.qtyIn; s.otherOut += r.qtyOut;
        }
        s.net += r.qtyIn - r.qtyOut;
    }
    s.purchasesNet = s.purchasedIn - s.supplierReturned;
    s.returnedIn = s.returnedPos + s.returnedB2b;
    s.soldOut = s.soldPos + s.soldB2b;
    s.creditNotes = returns.size;
    return s;
}
