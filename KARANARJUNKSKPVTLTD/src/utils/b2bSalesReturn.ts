/**
 * B2B Sales Return (credit note) — logic for returns against B2B GST invoices
 * (salesOrders with invoiceType 'B2B_GST', written by B2BInvoicePage).
 *
 * This is SEPARATE from the POS / B2C return flow in ReturnsPage. The two share
 * only the generic pieces: the `returns` collection, the additive linkage
 * fields on the original bill (returnedQty / returnTotal / returnIds /
 * hasReturns) and the stock-restore helper. Everything specific to B2B lives
 * here:
 *
 *   • Line value. B2B lines store a GST-inclusive `rate`, a `discountPct` and
 *     `grossAmount = rate × qty × (1 − disc%)`. The invoice total is the
 *     rounded sum of grossAmount (GST is reverse-calculated from it), so a
 *     returned unit is worth grossAmount / quantity. POS lines use `mrp`
 *     instead, and are never read here.
 *
 *   • Money. A B2B return is a credit note against the retailer's account. It
 *     does NOT create a payment, and it never touches amountPaid, payments or
 *     paymentAllocations. The retailer's balance is worked out live as
 *     Σ(invoice total − returnTotal) − Σ(payments)
 *     (see retailerFinancials.salesOrderTotal). So the return lowers what the
 *     retailer owes. If the invoice was already paid beyond its new net value,
 *     the excess stays a credit on the account.
 */
// Pure helpers only (no Firestore); the commit lives in
// services/b2bSalesReturnService.ts.
import { resolveAmountPaid } from './salesReport';
import { salesOrderGrossTotal } from './retailerFinancials';

// ── Shapes (subset of the B2B_GST salesOrders document) ────────────────────────

export interface B2BInvoiceLine {
    productId?: string;
    itemDescription?: string;
    mfgCompany?: string;
    hsnCode?: string;
    sku?: string;
    batchNo?: string;
    expDate?: string;
    per?: string;
    gstPct?: number | string;
    quantity?: number | string;
    rate?: number | string;
    discountPct?: number | string;
    grossAmount?: number | string;
}

export interface B2BInvoice {
    id: string;
    orderNumber?: string;
    invoiceType?: string;
    retailerId?: string;
    retailerName?: string;
    buyerGstin?: string;
    buyerAddress?: string;
    buyerContact?: string;
    invoiceDate?: string;
    grandTotal?: number;
    netAmount?: number;
    totalAmount?: number;
    amountPaid?: number;
    paidAmount?: number;
    paymentStatus?: string;
    modeOfPayment?: string;
    status?: string;
    deleted?: boolean;
    lineItems?: B2BInvoiceLine[];
    // Additive return linkage (absent until the first return).
    returnedQty?: Record<string, number>;
    returnTotal?: number;
    returnIds?: string[];
    hasReturns?: boolean;
}

export interface B2BReturnRow {
    lineIdx: number;
    returnQty: number;
}

export interface B2BReturnLine {
    lineIdx: number;
    productId: string;
    productName: string;
    mfgCompany: string;
    hsnCode: string;
    batchNo: string;
    expDate: string;
    unit: string;
    gstPct: number;
    rate: number;
    discountPct: number;
    /** GST-inclusive value of one returned unit, after the line discount. */
    unitValue: number;
    originalQty: number;
    returnQty: number;
    /** GST-inclusive value of this return line. */
    amount: number;
    taxable: number;
    tax: number;
}

export interface B2BReturnComputation {
    lines: B2BReturnLine[];
    taxable: number;
    cgst: number;
    sgst: number;
    totalTax: number;
    /** Credit note value (GST-inclusive). */
    returnTotal: number;
    /** returnTotal − (taxable + tax): absorbs the invoice round-off on a final return. */
    roundOff: number;
    /** returnedQty map after this return (keyed by line index, as for POS). */
    nextReturnedQty: Record<string, number>;
    /** True when, after this return, every line has been fully returned. */
    fullyReturned: boolean;
}

export const B2B_RETURN_REASONS = [
    'Defective / Damaged',
    'Wrong Item Delivered',
    'Short / Excess Supply',
    'Quality Not Satisfactory',
    'Expired / Near Expiry',
    'Other',
] as const;

const EPSILON = 0.005;
const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

// ── Pure helpers ───────────────────────────────────────────────────────────────

/** Only B2B GST invoices take this flow (plain 'SO-' Sales Orders and POS bills do not). */
export const isB2BGstInvoice = (o: { invoiceType?: string }): boolean => o.invoiceType === 'B2B_GST';

/** Why this invoice cannot be returned, or null when it can. */
export function b2bReturnBlocker(o: B2BInvoice): string | null {
    if (!isB2BGstInvoice(o)) return 'Only B2B GST invoices can be returned here.';
    if (o.deleted) return 'This invoice has been deleted and cannot be returned.';
    if (String(o.status || '').toLowerCase() === 'cancelled') return 'This invoice is cancelled and cannot be returned.';
    if (!o.retailerId) return 'This invoice is not linked to a retailer, so a return cannot be recorded against an account.';
    if (!Array.isArray(o.lineItems) || o.lineItems.length === 0) return 'This invoice has no line items to return.';
    return null;
}

export const b2bLineName = (li: B2BInvoiceLine): string => String(li.itemDescription || '').trim() || 'Item';

/** GST-inclusive value of one unit of the line, after its discount — as billed. */
export function b2bLineUnitValue(li: B2BInvoiceLine): number {
    const qty = num(li.quantity);
    const gross = num(li.grossAmount);
    if (qty > 0 && gross > 0) return gross / qty;
    const disc = Math.max(0, Math.min(100, num(li.discountPct)));
    return Math.max(0, num(li.rate) * (1 - disc / 100));
}

export const alreadyReturnedQty = (o: B2BInvoice, lineIdx: number): number =>
    num(o.returnedQty?.[String(lineIdx)]);

export function returnableQty(o: B2BInvoice, lineIdx: number): number {
    const li = o.lineItems?.[lineIdx];
    if (!li) return 0;
    return Math.max(0, num(li.quantity) - alreadyReturnedQty(o, lineIdx));
}

/**
 * Compute a return against the given (fresh) invoice. Throws when a requested
 * quantity is invalid or exceeds what is still returnable on that line.
 *
 * The credit is the GST-inclusive line value of the units returned. When this
 * return completes a full return of the invoice, the credit is set to
 * exactly what is left of the invoice total, so the invoice nets to ₹0 and the
 * invoice round-off is not left behind. Cumulative returns can never exceed
 * the invoice total.
 */
export function computeB2BReturn(o: B2BInvoice, rows: B2BReturnRow[]): B2BReturnComputation {
    const items = o.lineItems || [];
    const nextReturnedQty: Record<string, number> = { ...(o.returnedQty || {}) };
    const lines: B2BReturnLine[] = [];
    const seen = new Set<number>();

    for (const r of rows) {
        if (!(r.returnQty > 0)) continue;
        if (seen.has(r.lineIdx)) throw new Error('A line appears twice in the return.');
        seen.add(r.lineIdx);
        const li = items[r.lineIdx];
        if (!li) throw new Error('A returned line no longer matches the invoice.');
        const name = b2bLineName(li);
        if (!Number.isFinite(r.returnQty)) throw new Error(`Invalid return quantity for "${name}".`);
        const orig = num(li.quantity);
        const prior = num(nextReturnedQty[String(r.lineIdx)]);
        const left = Math.max(0, orig - prior);
        if (r.returnQty > left + 1e-9) {
            throw new Error(`Cannot return ${r.returnQty} of "${name}". Only ${round2(left)} left to return.`);
        }
        const unitValue = b2bLineUnitValue(li);
        const amount = round2(unitValue * r.returnQty);
        const gstPct = num(li.gstPct);
        const taxable = amount / (1 + gstPct / 100);
        lines.push({
            lineIdx: r.lineIdx,
            productId: li.productId || '',
            productName: name,
            mfgCompany: li.mfgCompany || '',
            hsnCode: li.hsnCode || '',
            batchNo: li.batchNo || '',
            expDate: li.expDate || '',
            unit: li.per || '',
            gstPct,
            rate: num(li.rate),
            discountPct: Math.max(0, Math.min(100, num(li.discountPct))),
            unitValue: round2(unitValue),
            originalQty: orig,
            returnQty: r.returnQty,
            amount,
            taxable: round2(taxable),
            tax: round2(amount - taxable),
        });
        nextReturnedQty[String(r.lineIdx)] = prior + r.returnQty;
    }

    if (lines.length === 0) throw new Error('Enter a return quantity for at least one item.');

    const fullyReturned = items.every((li, idx) => num(nextReturnedQty[String(idx)]) >= num(li.quantity) - 1e-9);
    const invoiceTotal = salesOrderGrossTotal(o);
    const priorReturned = Math.max(0, num(o.returnTotal));
    const remainingValue = Math.max(0, round2(invoiceTotal - priorReturned));
    const lineSum = round2(lines.reduce((s, l) => s + l.amount, 0));
    const returnTotal = fullyReturned ? remainingValue : Math.min(lineSum, remainingValue);

    const taxable = round2(lines.reduce((s, l) => s + l.amount / (1 + l.gstPct / 100), 0));
    const totalTax = round2(lineSum - taxable);
    const cgst = round2(totalTax / 2);
    const sgst = round2(totalTax - cgst);

    return {
        lines,
        taxable,
        cgst,
        sgst,
        totalTax,
        returnTotal,
        roundOff: round2(returnTotal - lineSum),
        nextReturnedQty,
        fullyReturned,
    };
}

export interface B2BInvoiceBalance {
    /** Invoice total as billed (unchanged by returns). */
    invoiceTotal: number;
    /** Cumulative value returned (credit notes). */
    returned: number;
    /** invoiceTotal − returned: what the retailer owes for this invoice. */
    netTotal: number;
    /** amountPaid as recorded by the payment / allocation flows (never changed by a return). */
    paid: number;
    /** max(0, netTotal − paid). */
    outstanding: number;
    /** max(0, paid − netTotal): paid beyond the net value, a credit on the retailer's account. */
    excessCredit: number;
}

/** Per-invoice money position, optionally including a return about to be booked. */
export function b2bInvoiceBalance(o: B2BInvoice, additionalReturn = 0): B2BInvoiceBalance {
    const invoiceTotal = salesOrderGrossTotal(o);
    const returned = Math.min(invoiceTotal, round2(Math.max(0, num(o.returnTotal)) + Math.max(0, additionalReturn)));
    const netTotal = Math.max(0, round2(invoiceTotal - returned));
    const paid = resolveAmountPaid(o, invoiceTotal);
    return {
        invoiceTotal,
        returned,
        netTotal,
        paid,
        outstanding: Math.max(0, round2(netTotal - paid)),
        excessCredit: Math.max(0, round2(paid - netTotal)),
    };
}

/**
 * The invoice paymentStatus after a return. When the return leaves nothing to
 * collect, the invoice is settled ('Paid'), the same status the payment flows
 * write when nothing is outstanding. Otherwise the current status is kept: a
 * return never changes how much was paid.
 */
export function paymentStatusAfterReturn(o: B2BInvoice, additionalReturn: number): string | undefined {
    const bal = b2bInvoiceBalance(o, additionalReturn);
    return bal.outstanding <= EPSILON ? 'Paid' : o.paymentStatus;
}
