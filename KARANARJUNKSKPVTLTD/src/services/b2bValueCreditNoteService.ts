/**
 * Credit Note without a goods return, against a B2B GST invoice: Firestore
 * commit. The calculations live in utils/b2bValueCreditNote.ts (pure,
 * unit-tested); this file only reads, validates and writes.
 *
 * It writes what the B2B Sales Return commit writes (the credit note in
 * `returns`, the additive linkage on the invoice, the retailer's cached
 * counters, the shared B2B-CN counter) minus anything to do with stock:
 * products, stock batches and stock movements are never touched.
 */
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';
import { erpDateKey } from '../utils/dateRanges';
import { b2bInvoiceBalance, paymentStatusAfterReturn, type B2BInvoiceBalance } from '../utils/b2bSalesReturn';
import {
    VALUE_CREDIT_NOTE_KIND, computeValueCredit, valueCreditBlocker,
    type CreditableInvoice, type ValueCreditComputation, type ValueCreditRow,
} from '../utils/b2bValueCreditNote';
import { B2B_RETURN_COUNTER_ID, formatB2BReturnNumber } from './b2bSalesReturnService';

const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface SubmitValueCreditInput {
    tenantId: string;
    invoiceId: string;
    /** The retailer the user saw on screen; the commit fails if the invoice now belongs to another. */
    expectedRetailerId: string;
    rows: ValueCreditRow[];
    reason: string;
    notes: string;
    userId: string | null;
    userName: string;
}

export interface SubmitValueCreditResult {
    returnId: string;
    returnNumber: string;
    returnDate: string;
    returnTotal: number;
    computation: ValueCreditComputation;
    balanceAfter: B2BInvoiceBalance;
}

/**
 * One transaction: re-read and revalidate the invoice, create the credit note,
 * write the additive linkage on the invoice, adjust the retailer's cached
 * counters and take the next B2B credit-note number. Payments, allocations,
 * the invoice's own totals and all stock are left exactly as they were.
 */
export async function submitB2BValueCreditNote(input: SubmitValueCreditInput): Promise<SubmitValueCreditResult> {
    const { tenantId, invoiceId, expectedRetailerId, reason, notes, userId, userName } = input;
    const rows = input.rows.filter(r => r.amount > 0);
    if (rows.length === 0) throw new Error('Enter a credit amount for at least one item.');

    const invoiceRef = getTenantDoc(db, tenantId, 'salesOrders', invoiceId);
    const counterRef = getTenantDoc(db, tenantId, 'counters', B2B_RETURN_COUNTER_ID);
    const retailerRef = getTenantDoc(db, tenantId, 'retailers', expectedRetailerId);
    const newNoteRef = doc(getTenantCollection(db, tenantId, 'returns'));

    let result: SubmitValueCreditResult | null = null;

    await runTransaction(db, async (tx) => {
        // ---- READS ----
        const invSnap = await tx.get(invoiceRef);
        if (!invSnap.exists()) throw new Error('The original invoice no longer exists.');
        const inv = { id: invSnap.id, ...invSnap.data() } as CreditableInvoice;

        const blocker = valueCreditBlocker(inv);
        if (blocker) throw new Error(blocker);
        if (inv.retailerId !== expectedRetailerId) {
            throw new Error('This invoice is now linked to a different retailer. Reopen it and try again.');
        }
        const retailerSnap = await tx.get(retailerRef);
        if (!retailerSnap.exists()) throw new Error('The retailer for this invoice could not be found.');
        const counterSnap = await tx.get(counterRef);

        // ---- COMPUTE (against the fresh doc: concurrency guard) ----
        const comp = computeValueCredit(inv, rows);
        const before = b2bInvoiceBalance(inv);
        const after = b2bInvoiceBalance(inv, comp.returnTotal);

        const seq = (counterSnap.exists() ? num(counterSnap.data().lastReturnNumber) : 0) + 1;
        const returnNumber = formatB2BReturnNumber(seq);
        const returnDate = erpDateKey(); // India day: the UTC day is yesterday until 05:30

        // ---- WRITES ----
        // 1) The credit note: same shape as a B2B Sales Return credit note, so
        //    the screens that list those read it; noteKind tells them apart.
        tx.set(newNoteRef, {
            returnType: 'VALUE_CREDIT',
            noteKind: VALUE_CREDIT_NOTE_KIND,
            channel: 'b2b',
            documentType: 'CREDIT_NOTE',
            returnNumber,
            originalOrderId: inv.id,
            originalOrderNumber: inv.orderNumber || '',
            originalInvoiceType: 'B2B_GST',
            originalInvoiceDate: inv.invoiceDate || '',
            originalInvoiceTotal: before.invoiceTotal,
            retailerId: inv.retailerId,
            customerName: inv.retailerName || '',
            buyerGstin: inv.buyerGstin || '',
            buyerAddress: inv.buyerAddress || '',
            phoneNumber: inv.buyerContact || '',
            lineItems: comp.lines,
            taxableReturn: comp.taxable,
            cgstReturn: comp.cgst,
            sgstReturn: comp.sgst,
            totalTaxReturn: comp.totalTax,
            roundOff: 0,
            returnTotal: comp.returnTotal,
            fullReturn: false,
            stockRestored: false,
            // Applied against the retailer's account. No payment/refund record is created.
            settlement: 'credit_to_account',
            invoicePaidAtReturn: before.paid,
            invoiceOutstandingBefore: before.outstanding,
            invoiceOutstandingAfter: after.outstanding,
            accountCreditCreated: Math.max(0, round2(after.excessCredit - before.excessCredit)),
            reason,
            notes: notes.trim(),
            status: 'completed',
            createdBy: userId,
            createdByName: userName,
            returnDate,
            createdAt: serverTimestamp(),
        });

        // 2) Additive linkage on the ORIGINAL invoice. grandTotal, lineItems,
        //    returnedQty, amountPaid and linkedPaymentIds stay exactly as they were.
        const invoiceUpdate: Record<string, unknown> = {
            creditedValue: comp.nextCreditedValue,
            returnTotal: round2(num(inv.returnTotal) + comp.returnTotal),
            returnIds: [...(Array.isArray(inv.returnIds) ? inv.returnIds : []), newNoteRef.id],
            hasReturns: true,
            updatedAt: serverTimestamp(),
        };
        const nextStatus = paymentStatusAfterReturn(inv, comp.returnTotal);
        if (nextStatus && nextStatus !== inv.paymentStatus) invoiceUpdate.paymentStatus = nextStatus;
        tx.update(invoiceRef, invoiceUpdate);

        // 3) Retailer cached counters, exactly as a B2B Sales Return adjusts them.
        const rd = retailerSnap.data() as { totalSales?: number; outstandingAmount?: number };
        tx.update(retailerRef, {
            totalSales: Math.max(0, round2(num(rd.totalSales) - comp.returnTotal)),
            outstandingAmount: Math.max(0, round2(num(rd.outstandingAmount) - comp.returnTotal)),
            updatedAt: serverTimestamp(),
        });

        // 4) The shared B2B credit-note counter: one unbroken B2B-CN series.
        tx.set(counterRef, { lastReturnNumber: seq }, { merge: true });

        result = { returnId: newNoteRef.id, returnNumber, returnDate, returnTotal: comp.returnTotal, computation: comp, balanceAfter: after };
    });

    const done = result as SubmitValueCreditResult | null;
    if (!done) throw new Error('Could not save the credit note. Please try again.');
    return done;
}
