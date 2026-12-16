/**
 * Retailer detail page → Sales Returns tab: the B2B Sales Returns (credit notes)
 * booked against one retailer's B2B GST invoices, and their effect on each
 * invoice. Pure helpers only (no Firestore, no React).
 *
 * Nothing is recalculated in a new way here. The money position of every
 * invoice comes from b2bInvoiceBalance() — the same function the B2B return
 * flow and the Sales Returns page use — and the returned amount comes from the
 * cumulative `returnTotal` the return transaction writes on the invoice, which
 * is also what the retailer's summary cards net (retailerFinancials). The
 * credit-note documents are only the breakdown of that figure: they are listed
 * and reconciled against it, never added to it, so a return cannot be counted
 * twice.
 *
 *   Net invoice value = invoice total − returned
 *   Outstanding       = max(0, net − paid)
 *   Excess credit     = max(0, paid − net)   (credit on the retailer's account)
 *
 * A B2B return never creates a refund or payment record (settlement
 * 'credit_to_account'), so no refund is ever reported as paid.
 */
import { b2bInvoiceBalance, b2bLineName, isB2BGstInvoice, type B2BInvoice, type B2BInvoiceBalance } from './b2bSalesReturn';
import { isLiveSalesOrder } from './retailerFinancials';
import type { B2BCreditNoteDoc } from './b2bCreditNoteHtml';

/** A `returns` document with channel 'b2b' (written by b2bSalesReturnService). */
export interface RetailerCreditNote extends B2BCreditNoteDoc {
    id: string;
    channel?: string;
    retailerId?: string;
    originalOrderId?: string;
    createdAt?: { toDate?: () => Date; seconds?: number };
    fullReturn?: boolean;
    settlement?: string;
    status?: string;
    invoicePaidAtReturn?: number;
    invoiceOutstandingBefore?: number;
    invoiceOutstandingAfter?: number;
    accountCreditCreated?: number;
}

/** One product line of an invoice with units returned, cumulative over all its credit notes. */
export interface ReturnedProductLine {
    lineIdx: number;
    productName: string;
    unit: string;
    batchNo: string;
    billedQty: number;
    returnedQty: number;
}

export type ReturnIssue =
    /** The credit notes found do not add up to the invoice's recorded return total. */
    | { kind: 'total_mismatch'; creditNoteTotal: number; invoiceReturnTotal: number }
    /** The invoice lists credit notes (returnIds) that were not found. */
    | { kind: 'missing_credit_notes'; count: number };

export interface ReturnedInvoiceRow {
    invoice: B2BInvoice;
    invoiceNumber: string;
    invoiceDate: string;
    /** Original total, returned, net, paid, outstanding and excess credit of the invoice. */
    balance: B2BInvoiceBalance;
    /** Credit notes against the invoice, oldest first. Empty when they could not be read. */
    creditNotes: RetailerCreditNote[];
    /** Number of credit notes: the documents when readable, else the invoice's returnIds. */
    creditNoteCount: number;
    returnedProducts: ReturnedProductLine[];
    issues: ReturnIssue[];
}

export interface RetailerReturnsSummary {
    invoices: number;
    creditNotes: number;
    invoiceTotal: number;
    returned: number;
    netTotal: number;
    paid: number;
    outstanding: number;
    excessCredit: number;
}

export interface RetailerSalesReturnsView {
    rows: ReturnedInvoiceRow[];
    summary: RetailerReturnsSummary;
    /**
     * Credit notes for this retailer that point at no live returned invoice of
     * theirs (deleted / cancelled invoice, or a broken reference). Listed for
     * information only; never counted in any total.
     */
    unlinkedCreditNotes: RetailerCreditNote[];
}

const EPSILON = 0.005;
const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A live B2B GST invoice that carries a Sales Return: the same linkage the
 * B2B Orders tab uses for its "Returned ₹…" badge.
 */
export const isReturnedB2BInvoice = (o: B2BInvoice): boolean =>
    isB2BGstInvoice(o) && isLiveSalesOrder(o) && (!!o.hasReturns || num(o.returnTotal) > EPSILON);

/** Sort key for a credit note: its return date, then creation time. */
function creditNoteSortKey(cn: RetailerCreditNote): string {
    const secs = cn.createdAt?.seconds ?? (cn.createdAt?.toDate ? Math.floor(cn.createdAt.toDate().getTime() / 1000) : 0);
    return `${cn.returnDate || ''}|${String(secs).padStart(12, '0')}|${cn.returnNumber || ''}`;
}

/** Units returned per invoice line, from the invoice's cumulative returnedQty map. */
export function returnedProductLines(o: B2BInvoice): ReturnedProductLine[] {
    const items = o.lineItems || [];
    const out: ReturnedProductLine[] = [];
    items.forEach((li, idx) => {
        const returnedQty = num(o.returnedQty?.[String(idx)]);
        if (returnedQty <= 0) return;
        out.push({
            lineIdx: idx,
            productName: b2bLineName(li),
            unit: li.per || '',
            batchNo: li.batchNo || '',
            billedQty: num(li.quantity),
            returnedQty,
        });
    });
    return out;
}

/**
 * Build the Sales Returns view for one retailer.
 *
 * @param invoices     The retailer's salesOrders as loaded on the page.
 * @param creditNotes  Their B2B credit notes, or null when the documents could
 *                     not be read (role without access): rows are then built
 *                     from the invoice linkage alone and nothing is reconciled.
 * @param opts.retailerId  Credit notes for another retailer are ignored.
 * @param opts.include     Optional row filter (the page's period filter). Only
 *                         decides which invoices are shown; a credit note of a
 *                         filtered-out invoice is not reported as unlinked.
 */
export function buildRetailerSalesReturns(
    invoices: B2BInvoice[],
    creditNotes: RetailerCreditNote[] | null,
    opts: { retailerId: string; include?: (o: B2BInvoice) => boolean },
): RetailerSalesReturnsView {
    // Each invoice once, even if it appears twice in the input.
    const returned = new Map<string, B2BInvoice>();
    for (const o of invoices) {
        if (o?.id && !returned.has(o.id) && isReturnedB2BInvoice(o)) returned.set(o.id, o);
    }

    // Each credit note once (by document id), B2B only, this retailer only.
    const byInvoice = new Map<string, RetailerCreditNote[]>();
    const unlinkedCreditNotes: RetailerCreditNote[] = [];
    if (creditNotes) {
        const seen = new Set<string>();
        for (const cn of creditNotes) {
            if (!cn?.id || seen.has(cn.id)) continue;
            seen.add(cn.id);
            if (cn.channel && cn.channel !== 'b2b') continue;
            if (cn.retailerId && cn.retailerId !== opts.retailerId) continue;
            const invId = cn.originalOrderId || '';
            if (!invId || !returned.has(invId)) {
                unlinkedCreditNotes.push(cn);
                continue;
            }
            const arr = byInvoice.get(invId) || [];
            arr.push(cn);
            byInvoice.set(invId, arr);
        }
        for (const arr of byInvoice.values()) arr.sort((a, b) => creditNoteSortKey(a).localeCompare(creditNoteSortKey(b)));
    }

    const rows: ReturnedInvoiceRow[] = [];
    for (const o of returned.values()) {
        if (opts.include && !opts.include(o)) continue;
        const balance = b2bInvoiceBalance(o);
        const cns = byInvoice.get(o.id) || [];
        const returnIds = [...new Set((Array.isArray(o.returnIds) ? o.returnIds : []).filter(Boolean))];
        const issues: ReturnIssue[] = [];

        if (creditNotes) {
            const creditNoteTotal = round2(cns.reduce((s, cn) => s + Math.max(0, num(cn.returnTotal)), 0));
            if (Math.abs(creditNoteTotal - balance.returned) > 0.01) {
                issues.push({ kind: 'total_mismatch', creditNoteTotal, invoiceReturnTotal: balance.returned });
            }
            const found = new Set(cns.map(cn => cn.id));
            const missing = returnIds.filter(rid => !found.has(rid)).length;
            if (missing > 0) issues.push({ kind: 'missing_credit_notes', count: missing });
        }

        rows.push({
            invoice: o,
            invoiceNumber: o.orderNumber || o.id.slice(-8).toUpperCase(),
            invoiceDate: o.invoiceDate || '',
            balance,
            creditNotes: cns,
            creditNoteCount: creditNotes ? cns.length : returnIds.length,
            returnedProducts: returnedProductLines(o),
            issues,
        });
    }

    // Newest invoice first, as on the B2B Orders tab.
    rows.sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate) || b.invoiceNumber.localeCompare(a.invoiceNumber));

    const sum = (pick: (r: ReturnedInvoiceRow) => number) => round2(rows.reduce((s, r) => s + pick(r), 0));
    return {
        rows,
        unlinkedCreditNotes,
        summary: {
            invoices: rows.length,
            creditNotes: rows.reduce((s, r) => s + r.creditNoteCount, 0),
            invoiceTotal: sum(r => r.balance.invoiceTotal),
            returned: sum(r => r.balance.returned),
            netTotal: sum(r => r.balance.netTotal),
            paid: sum(r => r.balance.paid),
            outstanding: sum(r => r.balance.outstanding),
            excessCredit: sum(r => r.balance.excessCredit),
        },
    };
}
