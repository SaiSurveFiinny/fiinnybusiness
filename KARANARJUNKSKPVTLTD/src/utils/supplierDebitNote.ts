/**
 * Debit Note to a supplier (the supplier's credit note to us), raised against
 * one purchase bill (supplierInvoices). Pure helpers only (no Firestore); the
 * commit lives in services/supplierDebitNoteService.ts.
 *
 * Two kinds:
 *   • 'goods' — a purchase return: units of a bill line go back to the
 *     supplier. Stock comes down by those units (from the batch the bill
 *     created) and the note is worth what those units were billed at.
 *   • 'value' — no goods move: a rate difference, a short supply, a discount
 *     or a claim the supplier settles in money. The amount is typed per line.
 *
 * Either way the note lowers what we owe the supplier:
 *   outstanding = purchase orders + bills − payments − debit notes
 * (utils/supplierLedgerSync.ts and the supplier ledger page both apply it).
 *
 * The bill itself is never rewritten. It only gets additive linkage fields —
 * debitedQty / debitedValue (per line), debitNoteTotal, debitNoteIds — so a
 * line can never be debited for more than it was billed.
 */
import type { Timestamp } from 'firebase/firestore';

// ── Shapes ──────────────────────────────────────────────────────────────────

/** A line of a supplierInvoices document, as saved by SupplierInvoicePage. */
export interface PurchaseBillLine {
    productId?: string;
    productName?: string;
    manufacturer?: string;
    batchNumber?: string;
    expiryDate?: string;
    gstPct?: number | string;
    rateWithoutGst?: number | string;
    quantity?: number | string;
    amountWithoutGst?: number | string;
    gstAmount?: number | string;
    finalAmount?: number | string;
}

/** A supplierInvoices document, as far as a debit note reads it. */
export interface PurchaseBill {
    id: string;
    supplierId?: string | null;
    supplierName?: string;
    supplierGstin?: string;
    supplierInvoiceNumber?: string;
    internalPurchaseId?: string;
    invoiceDate?: string;
    netAmount?: number | string;
    deleted?: boolean;
    lines?: PurchaseBillLine[];
    // Additive debit-note linkage (absent until the first debit note).
    debitedQty?: Record<string, number>;
    debitedValue?: Record<string, number>;
    debitNoteTotal?: number;
    debitNoteIds?: string[];
}

/** An inventoryBatches document created by that bill (matched to a line by product name + batch number). */
export interface BillBatch {
    id: string;
    productId?: string;
    productName?: string;
    batchNumber?: string;
    quantity?: number | string;
}

export type DebitNoteKind = 'goods' | 'value';

export interface DebitRow {
    lineIdx: number;
    /** 'goods': units going back to the supplier. */
    qty?: number;
    /** 'value': amount for the line, GST-inclusive. */
    amount?: number;
}

export interface DebitLine {
    lineIdx: number;
    productId: string;
    productName: string;
    batchNumber: string;
    /** The stock batch the units leave ('' on a value-only note). */
    batchDocId: string;
    gstPct: number;
    /** Purchase rate per unit, before GST. */
    rateWithoutGst: number;
    billedQty: number;
    /** Units returned (0 on a value-only note). */
    returnQty: number;
    taxable: number;
    gst: number;
    /** GST-inclusive value of the line of the note. */
    amount: number;
}

export interface DebitComputation {
    kind: DebitNoteKind;
    lines: DebitLine[];
    taxableAmount: number;
    gstAmount: number;
    /** Debit note value (GST-inclusive): what comes off the supplier's balance. */
    totalAmount: number;
    nextDebitedQty: Record<string, number>;
    nextDebitedValue: Record<string, number>;
}

/** A saved supplierDebitNotes document. */
export interface SupplierDebitNote {
    id: string;
    noteNumber?: string;
    noteDate?: string;
    noteKind?: DebitNoteKind;
    supplierId?: string;
    supplierName?: string;
    supplierGstin?: string;
    purchaseInvoiceId?: string;
    purchaseInvoiceNumber?: string;
    internalPurchaseId?: string;
    purchaseInvoiceDate?: string;
    lines?: DebitLine[];
    taxableAmount?: number;
    gstAmount?: number;
    totalAmount?: number;
    stockReduced?: boolean;
    reason?: string;
    notes?: string;
    status?: string;
    deleted?: boolean;
    createdByName?: string;
    createdAt?: Timestamp;
}

export const DEBIT_NOTE_REASONS: Record<DebitNoteKind, readonly string[]> = {
    goods: ['Defective / Damaged', 'Expired / Near Expiry', 'Wrong Item Received', 'Excess Supply', 'Quality Not Satisfactory', 'Other'],
    value: ['Rate Difference', 'Short Supply', 'Discount / Scheme', 'Quality Claim (goods not returned)', 'Other'],
};

export const DEBIT_NOTE_COUNTER_ID = 'supplierDebitNoteCounter';
export const formatDebitNoteNumber = (seq: number): string => `DN-${seq.toString().padStart(4, '0')}`;

// ── Helpers ─────────────────────────────────────────────────────────────────

const EPSILON = 0.005;
const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const roundQty = (n: number) => Math.round(n * 1000) / 1000;
const key = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export const billNumber = (b: PurchaseBill): string =>
    String(b.supplierInvoiceNumber || b.internalPurchaseId || b.id.slice(-8).toUpperCase());

export const billLineName = (li: PurchaseBillLine): string => String(li.productName || '').trim() || 'Item';

/** What the line was billed at: quantity, taxable value, GST and GST-inclusive total. */
export function billLineFigures(li: PurchaseBillLine) {
    const qty = num(li.quantity);
    const rate = num(li.rateWithoutGst);
    const gstPct = num(li.gstPct);
    const taxable = li.amountWithoutGst !== undefined && li.amountWithoutGst !== '' ? num(li.amountWithoutGst) : round2(rate * qty);
    const gst = li.gstAmount !== undefined && li.gstAmount !== '' ? num(li.gstAmount) : round2(taxable * gstPct / 100);
    const total = li.finalAmount !== undefined && li.finalAmount !== '' ? num(li.finalAmount) : round2(taxable + gst);
    return { qty, rate, gstPct, taxable: round2(taxable), gst: round2(gst), total: round2(total) };
}

/** The bill total the supplier ledger uses (netAmount), falling back to the sum of its lines. */
export function billTotal(b: PurchaseBill): number {
    if (b.netAmount !== undefined && b.netAmount !== '') return round2(num(b.netAmount));
    return round2((b.lines || []).reduce((s, li) => s + billLineFigures(li).total, 0));
}

/** What is left of the bill after every debit note so far. */
export const billDebitableValue = (b: PurchaseBill): number =>
    Math.max(0, round2(billTotal(b) - Math.max(0, num(b.debitNoteTotal))));

export const debitedQty = (b: PurchaseBill, lineIdx: number): number => Math.max(0, num(b.debitedQty?.[String(lineIdx)]));

/** Units of the line that can still go back: billed − already returned. */
export function lineReturnableQty(b: PurchaseBill, lineIdx: number): number {
    const li = b.lines?.[lineIdx];
    return li ? Math.max(0, roundQty(num(li.quantity) - debitedQty(b, lineIdx))) : 0;
}

/** GST-inclusive value already debited on the line: returned units at the billed value, plus value-only debits. */
export function lineDebitedSoFar(b: PurchaseBill, lineIdx: number): number {
    const li = b.lines?.[lineIdx];
    if (!li) return 0;
    const f = billLineFigures(li);
    const unit = f.qty > 0 ? f.total / f.qty : 0;
    return round2(debitedQty(b, lineIdx) * unit + Math.max(0, num(b.debitedValue?.[String(lineIdx)])));
}

/** The most that can still be debited on a line: never more than the line, never more than the bill. */
export function lineDebitableValue(b: PurchaseBill, lineIdx: number): number {
    const li = b.lines?.[lineIdx];
    if (!li) return 0;
    const left = Math.max(0, round2(billLineFigures(li).total - lineDebitedSoFar(b, lineIdx)));
    return Math.min(left, billDebitableValue(b));
}

/** The stock batch a bill line created: same product name and batch number (how the purchase posting keys it). */
export function batchForLine(li: PurchaseBillLine, batches: BillBatch[]): BillBatch | undefined {
    const name = key(li.productName);
    const batchNo = key(li.batchNumber);
    return batches.find(b => key(b.productName) === name && key(b.batchNumber) === batchNo);
}

/** Why this bill cannot take a debit note, or null when it can. */
export function debitNoteBlocker(b: PurchaseBill): string | null {
    if (b.deleted) return 'This purchase bill has been deleted, so a debit note cannot be raised against it.';
    if (!b.supplierId) return 'This purchase bill is not linked to a supplier account, so a debit note cannot be recorded against one.';
    if (!Array.isArray(b.lines) || b.lines.length === 0) return 'This purchase bill has no line items to debit.';
    return null;
}

// ── Compute ─────────────────────────────────────────────────────────────────

/**
 * Work out a debit note against the given (fresh) bill. For a goods return,
 * `batches` are the stock batches of that bill: a line can only send back
 * units that are still in its batch. Throws when a quantity or amount is
 * invalid or exceeds what is left.
 */
export function computeDebitNote(b: PurchaseBill, kind: DebitNoteKind, rows: DebitRow[], batches: BillBatch[] = []): DebitComputation {
    const items = b.lines || [];
    const nextDebitedQty: Record<string, number> = { ...(b.debitedQty || {}) };
    const nextDebitedValue: Record<string, number> = { ...(b.debitedValue || {}) };
    const lines: DebitLine[] = [];
    const seen = new Set<number>();
    const takenFromBatch = new Map<string, number>();

    for (const r of rows) {
        const entered = kind === 'goods' ? num(r.qty) : num(r.amount);
        if (!(entered > 0)) continue;
        if (seen.has(r.lineIdx)) throw new Error('A line appears twice in the debit note.');
        seen.add(r.lineIdx);
        const li = items[r.lineIdx];
        if (!li) throw new Error('A line of the debit note no longer matches the purchase bill.');
        const name = billLineName(li);
        const f = billLineFigures(li);
        const batch = batchForLine(li, batches);
        const base = {
            lineIdx: r.lineIdx,
            productId: batch?.productId || li.productId || '',
            productName: name,
            batchNumber: String(li.batchNumber || '').trim(),
            gstPct: f.gstPct,
            rateWithoutGst: f.rate,
            billedQty: f.qty,
        };

        if (kind === 'goods') {
            const qty = roundQty(entered);
            const returnable = lineReturnableQty(b, r.lineIdx);
            if (qty > returnable + 1e-9) throw new Error(`Cannot return ${qty} of "${name}". Only ${returnable} left to return on this bill.`);
            if (!batch) throw new Error(`The stock batch for "${name}" was not found, so its goods cannot be returned here. Raise a value-only debit note instead.`);
            const used = takenFromBatch.get(batch.id) ?? 0;
            const inStock = Math.max(0, num(batch.quantity) - used);
            if (qty > inStock + 1e-9) throw new Error(`Cannot return ${qty} of "${name}". Only ${roundQty(inStock)} of this batch is still in stock.`);
            takenFromBatch.set(batch.id, used + qty);

            // Returning everything that is left takes exactly what is left of the line, so no paise are stranded.
            const all = Math.abs(qty - returnable) < 1e-9;
            const value = all ? Math.max(0, round2(f.total - lineDebitedSoFar(b, r.lineIdx))) : round2(f.total / f.qty * qty);
            const amount = Math.min(value, lineDebitableValue(b, r.lineIdx));
            const taxable = round2(amount / (1 + f.gstPct / 100));
            lines.push({ ...base, batchDocId: batch.id, returnQty: qty, taxable, gst: round2(amount - taxable), amount });
            nextDebitedQty[String(r.lineIdx)] = roundQty(debitedQty(b, r.lineIdx) + qty);
        } else {
            if (!Number.isFinite(entered)) throw new Error(`Invalid amount for "${name}".`);
            const amount = round2(entered);
            const left = lineDebitableValue(b, r.lineIdx);
            if (amount > left + EPSILON) throw new Error(`Cannot debit ₹${amount} on "${name}". Only ₹${left} is left to debit on this line.`);
            const taxable = round2(amount / (1 + f.gstPct / 100));
            lines.push({ ...base, batchDocId: '', returnQty: 0, taxable, gst: round2(amount - taxable), amount });
            nextDebitedValue[String(r.lineIdx)] = round2(Math.max(0, num(nextDebitedValue[String(r.lineIdx)])) + amount);
        }
    }

    if (lines.length === 0) throw new Error(kind === 'goods' ? 'Enter a return quantity for at least one item.' : 'Enter an amount for at least one item.');

    const totalAmount = round2(lines.reduce((s, l) => s + l.amount, 0));
    const remaining = billDebitableValue(b);
    if (totalAmount > remaining + EPSILON) {
        throw new Error(`The debit note (₹${totalAmount}) is more than what is left of the bill (₹${remaining}).`);
    }
    const taxableAmount = round2(lines.reduce((s, l) => s + l.taxable, 0));
    return { kind, lines, taxableAmount, gstAmount: round2(totalAmount - taxableAmount), totalAmount, nextDebitedQty, nextDebitedValue };
}
