/**
 * Worklist → B2B Invoices: per-invoice figures, return state, search and order.
 *
 * Money uses exactly the helpers the page and Order History already use; this
 * module only gathers them so the table, the summary cards, the filters and the
 * exports read one set of numbers:
 *
 *   billed       = resolveBillAmount            (invoice total as billed, never changed by a return)
 *   net          = salesAmountAfterReturns      (billed − cumulative returnTotal)
 *   returned     = billed − net                 (the "₹billed − ₹returned" Order History shows)
 *   paid         = resolveAmountPaid            (amountPaid, kept by the payment / allocation flows)
 *   applied      = min(net, paid)
 *   outstanding  = resolveBillOutstanding(net, paid)
 *   excessPaid   = max(0, paid − net)           (b2bInvoiceBalance.excessCredit: stays a credit on the account)
 *
 * Every B2B credit note — goods returned or value-only — adds to the invoice's
 * cumulative `returnTotal` (and its id to `returnIds`), so several returns
 * against one invoice are counted once, here, and never as payments.
 */
import {
    isLiveSalesOrder, resolveAmountPaid, resolveBillAmount, resolveBillOutstanding, salesAmountAfterReturns,
    type RawSalesOrder,
} from './salesReport';
import { salesInvoiceIso } from './billFigures';

export type B2BListInvoice = RawSalesOrder & { id: string; returnIds?: string[] };
export type ReturnState = 'none' | 'partial' | 'full';
export type ReturnFilter = 'all' | 'none' | 'partial' | 'full';
export type PaymentLabel = 'Paid' | 'Partial' | 'Pending' | 'Returned';

export interface B2BInvoiceFigures {
    billed: number;
    returned: number;
    net: number;
    paid: number;
    applied: number;
    outstanding: number;
    excessPaid: number;
    returnState: ReturnState;
    /** Credit notes booked against the invoice (goods returns and value credit notes). */
    creditNotes: number;
    payment: PaymentLabel;
}

const EPSILON = 0.005;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function b2bInvoiceFigures(o: B2BListInvoice): B2BInvoiceFigures {
    const billed = resolveBillAmount(o);
    const net = salesAmountAfterReturns(o);
    const paid = resolveAmountPaid(o, billed);
    const outstanding = isLiveSalesOrder(o) ? resolveBillOutstanding(net, paid) : 0;
    const returned = Math.max(0, round2(billed - net));
    const returnState: ReturnState = returned <= EPSILON ? 'none' : net > EPSILON ? 'partial' : 'full';
    return {
        billed, returned, net, paid, outstanding, returnState,
        applied: Math.min(net, paid),
        excessPaid: Math.max(0, round2(paid - net)),
        creditNotes: Array.isArray(o.returnIds) ? o.returnIds.length : 0,
        // The page's existing badge rule, unchanged.
        payment: net === 0 && billed > 0 ? 'Returned' : outstanding <= 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Pending',
    };
}

/** The Paid / Pending pills (unchanged rule, same as Order History): a fully returned invoice is neither. */
export const isPaidInvoice = (f: B2BInvoiceFigures) => f.net > 0 && f.outstanding <= 0;
export const isPendingInvoice = (f: B2BInvoiceFigures) => f.outstanding > 0;
export const matchesReturnFilter = (f: B2BInvoiceFigures, r: ReturnFilter) => r === 'all' || f.returnState === r;

export const RETURN_STATE_LABEL: Record<ReturnState, string> = {
    none: 'No return', partial: 'Partial return', full: 'Fully returned',
};

const fold = (v: unknown) => String(v ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const compact = (v: unknown) => fold(v).replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Invoice number or customer name, ignoring case and extra spaces. Several words
 * must each match ("patil 040"). Invoice numbers also match without their
 * punctuation, so "sipl 26-27 040" and "2627040" find SIPL/26-27/040.
 */
export function matchesB2BInvoiceSearch(term: string, o: { orderNumber?: string; retailerName?: string }): boolean {
    const q = fold(term);
    if (!q) return true;
    const hay = `${fold(o.orderNumber)}\n${fold(o.retailerName || 'Walk-in')}`;
    const invoiceNo = compact(o.orderNumber);
    if (invoiceNo && compact(q) && invoiceNo.includes(compact(q))) return true;
    return q.split(' ').every(word => hay.includes(word) || (!!compact(word) && invoiceNo.includes(compact(word))));
}

/** Newest invoice date first; same day → higher invoice number first, so the order never shuffles. */
export function compareB2BInvoices(a: B2BListInvoice, b: B2BListInvoice): number {
    return (salesInvoiceIso(b) ?? '').localeCompare(salesInvoiceIso(a) ?? '')
        || String(b.orderNumber ?? '').localeCompare(String(a.orderNumber ?? ''), undefined, { numeric: true })
        || a.id.localeCompare(b.id);
}
