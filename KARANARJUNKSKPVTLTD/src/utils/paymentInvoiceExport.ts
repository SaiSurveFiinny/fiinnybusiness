/**
 * Filtering and invoice resolution for Worklist → Payments.
 *
 * A retailer payment doc (`retailers/{id}/payments/{pid}`) can point at sales
 * invoices in two ways, written by different flows:
 *   • `orderId`         — single-invoice payments (Record payment on an invoice,
 *                          the B2B invoice Cash auto-payment, the legacy quick
 *                          "mark paid", whose id is an `orders` doc, not a salesOrder).
 *   • `linkedOrderIds`  — every invoice the payment was allocated to; grows with
 *                          arrayUnion when one payment is split across invoices.
 * So one payment may cover several invoices and one invoice may be paid by
 * several payments. Nothing here writes or recalculates — it only reads.
 */
import { gstinStatus, matchesGst, normalizeGstin, partyKey, type GstFilter } from './billFilters';
import { salesInvoiceIso } from './billFigures';

// Firestore docs are loosely typed; fields are read defensively below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;

export type PaymentStatus = 'Paid' | 'Partial' | 'Outstanding' | 'Unlinked';

/** Every sales-order id a payment points at — `orderId` first, de-duplicated, blanks dropped. */
export function paymentInvoiceIds(p: { orderId?: unknown; linkedOrderIds?: unknown }): string[] {
    const ids: string[] = [];
    const add = (v: unknown) => {
        const s = typeof v === 'string' ? v.trim() : '';
        if (s && !ids.includes(s)) ids.push(s);
    };
    add(p.orderId);
    if (Array.isArray(p.linkedOrderIds)) p.linkedOrderIds.forEach(add);
    return ids;
}

/**
 * The invoice's own GSTIN, else the customer profile's — the same rule the
 * B2B Invoices worklist shows: a typo on the invoice doesn't hide a valid
 * GSTIN held on the profile.
 */
export function resolveBuyerGstin(own: unknown, profile: unknown): { gstin: string; fromProfile: boolean } {
    const o = normalizeGstin(own);
    const p = normalizeGstin(profile);
    if (o && (gstinStatus(o) === 'valid' || !p || gstinStatus(p) !== 'valid')) return { gstin: o, fromProfile: false };
    return p ? { gstin: p, fromProfile: true } : { gstin: '', fromProfile: false };
}

// ─── Filters ──────────────────────────────────────────────────────────────────

export interface FilterablePayment {
    retailerName: string;
    paymentDate: string;      // yyyy-mm-dd ('' when unknown)
    status: PaymentStatus;
    paymentMethod: string;
    gstin: string;
    invoiceNumber: string;
    reference: string;
}

export interface PaymentFilterState {
    /** [from, to] inclusive yyyy-mm-dd, or null for all dates. */
    range: [string, string] | null;
    /** partyKey()s of the selected shop owners; empty = all. */
    parties: string[];
    gst: GstFilter;
    status: 'all' | PaymentStatus;
    method: string;           // 'all' or an exact method
    search: string;
}

export type PaymentFacet = 'gst' | 'status' | 'method';

/**
 * True when the payment passes every filter. Facets named in `ignore` are
 * skipped, so a filter's option counts can reflect all the *other* filters.
 */
export function paymentMatches(r: FilterablePayment, f: PaymentFilterState, ignore: PaymentFacet[] = []): boolean {
    if (f.range) {
        const [from, to] = f.range;
        if (!r.paymentDate || r.paymentDate < from || r.paymentDate > to) return false;
    }
    if (f.parties.length > 0 && !f.parties.includes(partyKey(r.retailerName))) return false;
    if (!ignore.includes('gst') && !matchesGst(r.gstin, f.gst)) return false;
    if (!ignore.includes('status') && f.status !== 'all' && r.status !== f.status) return false;
    if (!ignore.includes('method') && f.method !== 'all' && r.paymentMethod !== f.method) return false;
    const q = f.search.trim().toLowerCase();
    if (q) {
        return r.retailerName.toLowerCase().includes(q)
            || r.invoiceNumber.toLowerCase().includes(q)
            || r.reference.toLowerCase().includes(q)
            || r.paymentMethod.toLowerCase().includes(q);
    }
    return true;
}

// ─── Invoices for the PDF ZIP ─────────────────────────────────────────────────

export interface PaymentInvoiceSelection<T> {
    /** Unique B2B GST invoices to render, ordered by invoice date then number. */
    bills: (T & { id: string })[];
    /** Payments in the selection with no invoice reference at all. */
    unlinkedPayments: number;
    /** References that don't match any sales invoice we hold (labels, for the user). */
    missing: string[];
    /** Linked invoices left out because they're cancelled or in Recently Deleted. */
    cancelled: number;
    /** Linked sales orders that aren't B2B GST invoices (no invoice PDF exists for them). */
    notGstInvoice: number;
}

/**
 * Turns the filtered payment rows into the set of invoices to export. Each
 * invoice appears once however many payments point at it, and every invoice
 * a split payment was allocated to is included — not only the first.
 * Cancelled / deleted invoices are left out, as on the B2B Invoices export.
 */
export function selectInvoicesForPayments<T extends AnyRec>(
    payments: { linkedInvoiceIds: string[]; invoiceNumber: string }[],
    invoicesById: ReadonlyMap<string, T>,
): PaymentInvoiceSelection<T> {
    const seen = new Set<string>();
    const bills: (T & { id: string })[] = [];
    const missing: string[] = [];
    let unlinkedPayments = 0, cancelled = 0, notGstInvoice = 0;

    for (const p of payments) {
        if (p.linkedInvoiceIds.length === 0) { unlinkedPayments++; continue; }
        p.linkedInvoiceIds.forEach((id, i) => {
            if (seen.has(id)) return;
            seen.add(id);
            const inv = invoicesById.get(id);
            if (!inv) {
                // The payment's own orderNumber only describes its primary (first) link.
                missing.push(i === 0 && p.invoiceNumber && p.invoiceNumber !== '—' ? p.invoiceNumber : `#${id.slice(-6).toUpperCase()}`);
                return;
            }
            if (inv.invoiceType !== 'B2B_GST') { notGstInvoice++; return; }
            if (inv.deleted || inv.status === 'cancelled') { cancelled++; return; }
            bills.push({ ...inv, id });
        });
    }

    bills.sort((a, b) =>
        (salesInvoiceIso(a) ?? '').localeCompare(salesInvoiceIso(b) ?? '')
        || String(a.orderNumber ?? '').localeCompare(String(b.orderNumber ?? ''), undefined, { numeric: true }));

    return { bills, unlinkedPayments, missing, cancelled, notGstInvoice };
}
