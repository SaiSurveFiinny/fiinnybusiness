/**
 * Credit Note without a goods return ("value-only" credit note) against a B2B
 * GST invoice: a rate difference, a discount or scheme passed on later, a
 * price correction, a claim settled in money. Pure helpers only (no
 * Firestore); the commit lives in services/b2bValueCreditNoteService.ts.
 *
 * It rides on the B2B Sales Return plumbing so every screen that already
 * understands a B2B credit note keeps working without change:
 *
 *   • It is a `returns` document (channel 'b2b', documentType 'CREDIT_NOTE')
 *     numbered in the same B2B-CN-#### series, marked `noteKind: 'value'`.
 *   • Its value is added to the invoice's cumulative `returnTotal` (and its id
 *     to `returnIds`), which is what the retailer balance, the Sales Returns
 *     screens, the customer statement and the GST registers already net.
 *   • No stock moves, and `returnedQty` is left alone: no goods came back.
 *     The value credited per line is kept in a separate additive map,
 *     `creditedValue`, so a line can never be credited beyond what was billed.
 *   • Like a B2B return it never touches amountPaid or the payment entries.
 */
import {
    alreadyReturnedQty, b2bLineName, b2bLineUnitValue, isB2BGstInvoice,
    type B2BInvoice, type B2BInvoiceLine,
} from './b2bSalesReturn';
import { salesOrderGrossTotal } from './retailerFinancials';

export const VALUE_CREDIT_NOTE_KIND = 'value';

/** The invoice with the value-credit linkage this flow adds (absent until the first one). */
export type CreditableInvoice = B2BInvoice & { creditedValue?: Record<string, number> };

export interface ValueCreditRow {
    lineIdx: number;
    /** Credit for this line, GST-inclusive, in rupees. */
    amount: number;
}

/**
 * One line of the credit note. `returnQty` and `unitValue` are always 0: they
 * are kept so the screens that list a B2B credit note's lines read this one too.
 */
export interface ValueCreditLine {
    lineIdx: number;
    productId: string;
    productName: string;
    mfgCompany: string;
    hsnCode: string;
    batchNo: string;
    expDate: string;
    unit: string;
    gstPct: number;
    returnQty: 0;
    unitValue: 0;
    /** GST-inclusive value the line was billed at. */
    lineValue: number;
    /** Credit given on this line, GST-inclusive. */
    amount: number;
    taxable: number;
    tax: number;
}

export interface ValueCreditComputation {
    lines: ValueCreditLine[];
    taxable: number;
    cgst: number;
    sgst: number;
    totalTax: number;
    /** Credit note value (GST-inclusive). */
    returnTotal: number;
    /** creditedValue map after this credit note (keyed by line index). */
    nextCreditedValue: Record<string, number>;
}

/** Reasons offered on the form. Stored as text on the credit note. */
export const VALUE_CREDIT_REASONS = [
    'Rate Difference',
    'Discount / Scheme',
    'Price Correction',
    'Quality Claim (goods not returned)',
    'Other',
] as const;

const EPSILON = 0.005;
const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Why this invoice cannot take a credit note, or null when it can. */
export function valueCreditBlocker(o: CreditableInvoice): string | null {
    if (!isB2BGstInvoice(o)) return 'A credit note can only be raised here against a B2B GST invoice.';
    if (o.deleted) return 'This invoice has been deleted, so a credit note cannot be raised against it.';
    if (String(o.status || '').toLowerCase() === 'cancelled') return 'This invoice is cancelled, so a credit note cannot be raised against it.';
    if (!o.retailerId) return 'This invoice is not linked to a retailer, so a credit cannot be recorded against an account.';
    if (!Array.isArray(o.lineItems) || o.lineItems.length === 0) return 'This invoice has no line items to credit.';
    return null;
}

/** GST-inclusive value the line was billed at (after its discount). */
export function lineBilledValue(li: B2BInvoiceLine): number {
    const gross = num(li.grossAmount);
    return round2(gross > 0 ? gross : b2bLineUnitValue(li) * num(li.quantity));
}

/** Value already given back on the line: goods returned (at the billed unit value) plus earlier value credits. */
export function lineCreditedSoFar(o: CreditableInvoice, lineIdx: number): number {
    const li = o.lineItems?.[lineIdx];
    if (!li) return 0;
    return round2(alreadyReturnedQty(o, lineIdx) * b2bLineUnitValue(li) + Math.max(0, num(o.creditedValue?.[String(lineIdx)])));
}

/** What is left of the invoice value after every credit note so far. */
export function invoiceCreditableValue(o: CreditableInvoice): number {
    return Math.max(0, round2(salesOrderGrossTotal(o) - Math.max(0, num(o.returnTotal))));
}

/** The most that can still be credited on a line: never more than the line, never more than the invoice. */
export function lineCreditableValue(o: CreditableInvoice, lineIdx: number): number {
    const li = o.lineItems?.[lineIdx];
    if (!li) return 0;
    const left = Math.max(0, round2(lineBilledValue(li) - lineCreditedSoFar(o, lineIdx)));
    return Math.min(left, invoiceCreditableValue(o));
}

/** `percent` of what can still be credited on each line — the "same % on every line" helper of the form. */
export function spreadPercent(o: CreditableInvoice, percent: number): ValueCreditRow[] {
    const pct = Math.max(0, Math.min(100, num(percent)));
    return (o.lineItems || []).map((_, lineIdx) => ({ lineIdx, amount: round2(lineCreditableValue(o, lineIdx) * pct / 100) }));
}

/**
 * Work out a credit note against the given (fresh) invoice. Throws when an
 * amount is invalid, exceeds what is left on its line, or the total exceeds
 * what is left of the invoice.
 */
export function computeValueCredit(o: CreditableInvoice, rows: ValueCreditRow[]): ValueCreditComputation {
    const items = o.lineItems || [];
    const nextCreditedValue: Record<string, number> = { ...(o.creditedValue || {}) };
    const lines: ValueCreditLine[] = [];
    const seen = new Set<number>();

    for (const r of rows) {
        if (!(r.amount > 0)) continue;
        if (seen.has(r.lineIdx)) throw new Error('A line appears twice in the credit note.');
        seen.add(r.lineIdx);
        const li = items[r.lineIdx];
        if (!li) throw new Error('A credited line no longer matches the invoice.');
        const name = b2bLineName(li);
        if (!Number.isFinite(r.amount)) throw new Error(`Invalid credit amount for "${name}".`);
        const amount = round2(r.amount);
        const left = lineCreditableValue(o, r.lineIdx);
        if (amount > left + EPSILON) {
            throw new Error(`Cannot credit ₹${amount} on "${name}". Only ₹${left} is left to credit on this line.`);
        }
        const gstPct = num(li.gstPct);
        const taxable = round2(amount / (1 + gstPct / 100));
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
            returnQty: 0,
            unitValue: 0,
            lineValue: lineBilledValue(li),
            amount,
            taxable,
            tax: round2(amount - taxable),
        });
        nextCreditedValue[String(r.lineIdx)] = round2(Math.max(0, num(nextCreditedValue[String(r.lineIdx)])) + amount);
    }

    if (lines.length === 0) throw new Error('Enter a credit amount for at least one item.');

    const returnTotal = round2(lines.reduce((s, l) => s + l.amount, 0));
    const remaining = invoiceCreditableValue(o);
    if (returnTotal > remaining + EPSILON) {
        throw new Error(`The credit note (₹${returnTotal}) is more than what is left of the invoice (₹${remaining}).`);
    }
    const taxable = round2(lines.reduce((s, l) => s + l.amount / (1 + l.gstPct / 100), 0));
    const totalTax = round2(returnTotal - taxable);
    const cgst = round2(totalTax / 2);

    return { lines, taxable, cgst, sgst: round2(totalTax - cgst), totalTax, returnTotal, nextCreditedValue };
}
