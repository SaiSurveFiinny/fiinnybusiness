/**
 * B2B Sales Return: Firestore commit. The calculations live in
 * utils/b2bSalesReturn.ts (pure, unit-tested); this file only reads, validates
 * and writes. It is separate from the POS / B2C return flow in ReturnsPage.
 */
import { doc, getDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';
import { erpDateKey } from '../utils/dateRanges';
import { prepareStockReturn, recordStockMovements } from '../utils/stockDeduction';
import {
    b2bInvoiceBalance, b2bLineName, b2bReturnBlocker, computeB2BReturn, paymentStatusAfterReturn,
    type B2BInvoice, type B2BInvoiceBalance, type B2BReturnComputation, type B2BReturnRow,
} from '../utils/b2bSalesReturn';

const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;


export interface SubmitB2BReturnInput {
    tenantId: string;
    invoiceId: string;
    /** The retailer the user saw on screen; the commit fails if the invoice now belongs to another. */
    expectedRetailerId: string;
    rows: B2BReturnRow[];
    reason: string;
    notes: string;
    userId: string | null;
    userName: string;
}

export interface SubmitB2BReturnResult {
    returnId: string;
    returnNumber: string;
    returnTotal: number;
    computation: B2BReturnComputation;
    balanceAfter: B2BInvoiceBalance;
}

export const B2B_RETURN_COUNTER_ID = 'b2bSalesReturnCounter';
export const formatB2BReturnNumber = (seq: number): string => `B2B-CN-${seq.toString().padStart(4, '0')}`;

/**
 * One transaction: re-read and revalidate the invoice, create the return
 * (credit note) doc, restock, write the additive linkage on the invoice,
 * adjust the retailer's cached counters and bump the B2B credit-note counter.
 * Payments, allocations and the invoice's own totals are never written.
 */
export async function submitB2BSalesReturn(input: SubmitB2BReturnInput): Promise<SubmitB2BReturnResult> {
    const { tenantId, invoiceId, expectedRetailerId, rows, reason, notes, userId, userName } = input;
    const activeRows = rows.filter(r => r.returnQty > 0);
    if (activeRows.length === 0) throw new Error('Enter a return quantity for at least one item.');

    const invoiceRef = getTenantDoc(db, tenantId, 'salesOrders', invoiceId);
    const counterRef = getTenantDoc(db, tenantId, 'counters', B2B_RETURN_COUNTER_ID);
    const retailerRef = getTenantDoc(db, tenantId, 'retailers', expectedRetailerId);
    const newReturnRef = doc(getTenantCollection(db, tenantId, 'returns'));

    // Stock restore targets need queries, which cannot run inside a transaction.
    // Resolved from a plain read of the invoice; the transaction re-validates the
    // quantities against the fresh doc before anything is written.
    const preSnap = await getDoc(invoiceRef);
    if (!preSnap.exists()) throw new Error('The original invoice no longer exists.');
    const pre = { id: preSnap.id, ...preSnap.data() } as B2BInvoice;
    const preItems = pre.lineItems || [];
    const plan = await prepareStockReturn(tenantId, activeRows
        .filter(r => preItems[r.lineIdx])
        .map(r => {
            const li = preItems[r.lineIdx];
            return { productId: li.productId || '', productName: b2bLineName(li), qty: r.returnQty, batchNo: li.batchNo || undefined };
        }));

    let result: SubmitB2BReturnResult | null = null;
    let movements: Parameters<typeof recordStockMovements>[1] = [];

    await runTransaction(db, async (tx) => {
        movements = [];

        // ---- READS ----
        const invSnap = await tx.get(invoiceRef);
        if (!invSnap.exists()) throw new Error('The original invoice no longer exists.');
        const inv = { id: invSnap.id, ...invSnap.data() } as B2BInvoice;

        const blocker = b2bReturnBlocker(inv);
        if (blocker) throw new Error(blocker);
        if (inv.retailerId !== expectedRetailerId) {
            throw new Error('This invoice is now linked to a different retailer. Reopen it and try again.');
        }
        // The line items must still be the ones the stock plan was resolved from.
        for (const r of activeRows) {
            const a = preItems[r.lineIdx];
            const b = inv.lineItems?.[r.lineIdx];
            if (!a || !b || (a.productId || '') !== (b.productId || '') || num(a.quantity) !== num(b.quantity)) {
                throw new Error('The invoice was edited while you were preparing the return. Reopen it and try again.');
            }
        }

        const retailerSnap = await tx.get(retailerRef);
        if (!retailerSnap.exists()) throw new Error('The retailer for this invoice could not be found.');
        const counterSnap = await tx.get(counterRef);
        const productSnaps = await Promise.all(plan.productRestores.map(p => tx.get(getTenantDoc(db, tenantId, 'products', p.productId))));
        const batchSnaps = await Promise.all(plan.batchRestores.map(b => tx.get(getTenantDoc(db, tenantId, 'inventoryBatches', b.batchDocId))));

        // ---- COMPUTE (against the fresh doc: concurrency guard) ----
        const comp = computeB2BReturn(inv, activeRows);
        const before = b2bInvoiceBalance(inv);
        const after = b2bInvoiceBalance(inv, comp.returnTotal);
        if (comp.returnTotal <= 0) throw new Error('Nothing is left to credit on this invoice.');

        const seq = (counterSnap.exists() ? num(counterSnap.data().lastReturnNumber) : 0) + 1;
        const returnNumber = formatB2BReturnNumber(seq);
        const returnDate = erpDateKey(); // India day: the UTC day is yesterday until 05:30

        // ---- WRITES ----
        // 1) The credit note: a separate, traceable record of the return.
        tx.set(newReturnRef, {
            returnType: 'SALES_RETURN',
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
            roundOff: comp.roundOff,
            returnTotal: comp.returnTotal,
            fullReturn: comp.fullyReturned,
            // How the credit was applied: always against the retailer's account.
            // No payment/refund record is created.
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

        // 2) Restock — batch increments (skip a batch deleted since prepare()).
        for (let i = 0; i < plan.batchRestores.length; i++) {
            const b = plan.batchRestores[i];
            const snap = batchSnaps[i];
            if (!snap.exists()) continue;
            const newQty = num((snap.data() as { quantity?: number }).quantity) + b.qtyToAdd;
            tx.update(getTenantDoc(db, tenantId, 'inventoryBatches', b.batchDocId), { quantity: newQty, updatedAt: serverTimestamp() });
            movements.push({ productId: b.productId, productName: b.productName, batchNumber: b.batchNumber, qtyIn: b.qtyToAdd, qtyOut: 0, remainingBatchQty: newQty, remainingStock: newQty });
        }

        // 3) Restock — product loosePieces (box/loose recompute for non-batch products).
        for (let i = 0; i < plan.productRestores.length; i++) {
            const p = plan.productRestores[i];
            const snap = productSnaps[i];
            if (!snap.exists()) continue;
            const pdata = snap.data() as { loosePieces?: number; quantity?: number; boxCapacity?: number };
            const productRef = getTenantDoc(db, tenantId, 'products', p.productId);
            if (p.isBatchModel) {
                tx.update(productRef, { loosePieces: num(pdata.loosePieces) + p.qtyToAdd, updatedAt: serverTimestamp() });
            } else {
                const cap = num(pdata.boxCapacity) || 1;
                let loose = num(pdata.loosePieces) + p.qtyToAdd;
                let boxes = num(pdata.quantity);
                if (cap > 1 && loose >= cap) { boxes += Math.floor(loose / cap); loose = loose % cap; }
                tx.update(productRef, { quantity: boxes, loosePieces: loose, updatedAt: serverTimestamp() });
                movements.push({ productId: p.productId, productName: p.productName, batchNumber: '', qtyIn: p.qtyToAdd, qtyOut: 0, remainingBatchQty: 0, remainingStock: boxes * cap + loose });
            }
        }

        // 4) Additive linkage on the ORIGINAL invoice. grandTotal, lineItems,
        //    amountPaid and linkedPaymentIds are left exactly as they were.
        const invoiceUpdate: Record<string, unknown> = {
            returnedQty: comp.nextReturnedQty,
            returnTotal: round2(num(inv.returnTotal) + comp.returnTotal),
            returnIds: [...(Array.isArray(inv.returnIds) ? inv.returnIds : []), newReturnRef.id],
            hasReturns: true,
            updatedAt: serverTimestamp(),
        };
        const nextStatus = paymentStatusAfterReturn(inv, comp.returnTotal);
        if (nextStatus && nextStatus !== inv.paymentStatus) invoiceUpdate.paymentStatus = nextStatus;
        tx.update(invoiceRef, invoiceUpdate);

        // 5) Retailer cached counters (best-effort mirrors; the screens compute
        //    the balance live). Sales fall by the credit, and so does the balance
        //    owed, exactly as if the returned goods had never been billed.
        const rd = retailerSnap.data() as { totalSales?: number; outstandingAmount?: number };
        tx.update(retailerRef, {
            totalSales: Math.max(0, round2(num(rd.totalSales) - comp.returnTotal)),
            outstandingAmount: Math.max(0, round2(num(rd.outstandingAmount) - comp.returnTotal)),
            updatedAt: serverTimestamp(),
        });

        // 6) B2B credit-note counter (its own series, separate from POS CN-xxxx).
        tx.set(counterRef, { lastReturnNumber: seq }, { merge: true });

        result = { returnId: newReturnRef.id, returnNumber, returnTotal: comp.returnTotal, computation: comp, balanceAfter: after };
    });

    const done = result as SubmitB2BReturnResult | null;
    if (!done) throw new Error('Could not process the return. Please try again.');

    // Best-effort stock-movement audit trail (never blocks the committed return).
    if (movements.length > 0) {
        recordStockMovements(tenantId, movements, {
            type: 'sales_return',
            sourceType: 'B2B Sales Return',
            sourceId: done.returnId,
            sourceNumber: done.returnNumber,
            date: erpDateKey(),
        }).catch(console.error);
    }
    return done;
}
