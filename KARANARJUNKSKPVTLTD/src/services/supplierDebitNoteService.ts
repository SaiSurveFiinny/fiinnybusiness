/**
 * Debit Note to a supplier: Firestore commit. The calculations live in
 * utils/supplierDebitNote.ts (pure, unit-tested); this file only reads,
 * validates and writes.
 *
 * What one debit note writes, in one transaction:
 *   • the note itself in `supplierDebitNotes` (DN-#### from its own counter);
 *   • additive linkage on the purchase bill (debitedQty / debitedValue /
 *     debitNoteTotal / debitNoteIds) — the bill's own lines and totals stay;
 *   • for a goods return only: the units come out of the stock batch the bill
 *     created, and out of the product's stock.
 * Afterwards (best-effort, never blocking the saved note): the stock movement
 * trail and the supplier's cached ledger totals.
 */
import { addDoc, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, where } from 'firebase/firestore';
import { db } from '../firebase';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';
import { syncSupplierTotals } from '../utils/supplierLedgerSync';
import {
    DEBIT_NOTE_COUNTER_ID, billNumber, billTotal, computeDebitNote, debitNoteBlocker, formatDebitNoteNumber,
    type BillBatch, type DebitComputation, type DebitNoteKind, type DebitRow, type PurchaseBill, type SupplierDebitNote,
} from '../utils/supplierDebitNote';

const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const roundQty = (n: number) => Math.round(n * 1000) / 1000;

export interface SubmitDebitNoteInput {
    tenantId: string;
    invoiceId: string;
    /** The supplier the user saw on screen; the commit fails if the bill now belongs to another. */
    expectedSupplierId: string;
    kind: DebitNoteKind;
    rows: DebitRow[];
    /** 'YYYY-MM-DD' */
    noteDate: string;
    reason: string;
    notes: string;
    userId: string | null;
    userName: string;
}

export interface SubmitDebitNoteResult {
    note: SupplierDebitNote;
    computation: DebitComputation;
}

/** The stock batches a purchase bill created (inventoryBatches carry the bill id as sourceInvoiceId). */
export async function fetchBillBatches(tenantId: string, invoiceId: string): Promise<BillBatch[]> {
    const snap = await getDocs(query(getTenantCollection(db, tenantId, 'inventoryBatches'), where('sourceInvoiceId', '==', invoiceId)));
    return snap.docs.map(d => ({ id: d.id, ...d.data() } as BillBatch));
}

export async function submitSupplierDebitNote(input: SubmitDebitNoteInput): Promise<SubmitDebitNoteResult> {
    const { tenantId, invoiceId, expectedSupplierId, kind, noteDate, reason, notes, userId, userName } = input;
    const rows = input.rows.filter(r => (kind === 'goods' ? num(r.qty) : num(r.amount)) > 0);
    if (rows.length === 0) throw new Error(kind === 'goods' ? 'Enter a return quantity for at least one item.' : 'Enter an amount for at least one item.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(noteDate)) throw new Error('Choose the date of the debit note.');

    const billRef = getTenantDoc(db, tenantId, 'supplierInvoices', invoiceId);
    const counterRef = getTenantDoc(db, tenantId, 'counters', DEBIT_NOTE_COUNTER_ID);
    const newNoteRef = doc(getTenantCollection(db, tenantId, 'supplierDebitNotes'));

    // Which stock batches and products a goods return touches is resolved from a
    // plain read (a transaction cannot run the batch query); the transaction then
    // re-reads those exact documents and re-validates against them.
    let stockBatches: BillBatch[] = [];
    if (kind === 'goods') {
        const preSnap = await getDoc(billRef);
        if (!preSnap.exists()) throw new Error('The purchase bill no longer exists.');
        const pre = { id: preSnap.id, ...preSnap.data() } as PurchaseBill;
        const preComp = computeDebitNote(pre, kind, rows, await fetchBillBatches(tenantId, invoiceId));
        const wanted = new Map(preComp.lines.map(l => [l.batchDocId, l.productId]));
        stockBatches = [...wanted].map(([id, productId]) => ({ id, productId }));
    }
    const productIds = [...new Set(stockBatches.map(b => b.productId).filter((id): id is string => !!id))];

    let result: SubmitDebitNoteResult | null = null;
    let movements: Array<Record<string, unknown>> = [];

    await runTransaction(db, async (tx) => {
        movements = [];

        // ---- READS ----
        const billSnap = await tx.get(billRef);
        if (!billSnap.exists()) throw new Error('The purchase bill no longer exists.');
        const bill = { id: billSnap.id, ...billSnap.data() } as PurchaseBill;
        const blocker = debitNoteBlocker(bill);
        if (blocker) throw new Error(blocker);
        if (bill.supplierId !== expectedSupplierId) {
            throw new Error('This purchase bill is now linked to a different supplier. Reopen it and try again.');
        }
        const counterSnap = await tx.get(counterRef);
        const batchSnaps = await Promise.all(stockBatches.map(b => tx.get(getTenantDoc(db, tenantId, 'inventoryBatches', b.id))));
        const productSnaps = await Promise.all(productIds.map(id => tx.get(getTenantDoc(db, tenantId, 'products', id))));

        // ---- COMPUTE (against the fresh bill and the fresh stock: concurrency guard) ----
        const freshBatches: BillBatch[] = batchSnaps.filter(s => s.exists()).map(s => ({ id: s.id, ...s.data() } as BillBatch));
        const comp = computeDebitNote(bill, kind, rows, freshBatches);
        if (comp.totalAmount <= 0) throw new Error('Nothing is left to debit on this purchase bill.');

        const seq = (counterSnap.exists() ? num(counterSnap.data().lastNumber) : 0) + 1;
        const noteNumber = formatDebitNoteNumber(seq);

        // ---- WRITES ----
        // 1) The debit note.
        const note: Omit<SupplierDebitNote, 'id' | 'createdAt'> = {
            noteNumber,
            noteDate,
            noteKind: kind,
            supplierId: expectedSupplierId,
            supplierName: bill.supplierName || '',
            supplierGstin: bill.supplierGstin || '',
            purchaseInvoiceId: bill.id,
            purchaseInvoiceNumber: billNumber(bill),
            internalPurchaseId: bill.internalPurchaseId || '',
            purchaseInvoiceDate: bill.invoiceDate || '',
            lines: comp.lines,
            taxableAmount: comp.taxableAmount,
            gstAmount: comp.gstAmount,
            totalAmount: comp.totalAmount,
            stockReduced: kind === 'goods',
            reason,
            notes: notes.trim(),
            status: 'completed',
            deleted: false,
            createdByName: userName,
        };
        tx.set(newNoteRef, {
            ...note,
            purchaseInvoiceTotal: billTotal(bill),
            createdBy: userId,
            createdAt: serverTimestamp(),
        });

        // 2) Additive linkage on the purchase bill. Its lines, totals and
        //    postedLines stay exactly as they were.
        tx.update(billRef, {
            debitedQty: comp.nextDebitedQty,
            debitedValue: comp.nextDebitedValue,
            debitNoteTotal: round2(num(bill.debitNoteTotal) + comp.totalAmount),
            debitNoteIds: [...(Array.isArray(bill.debitNoteIds) ? bill.debitNoteIds : []), newNoteRef.id],
            hasDebitNotes: true,
            updatedAt: serverTimestamp(),
        });

        // 3) Goods return: units leave the batch the bill created, and the product's stock.
        if (kind === 'goods') {
            const batchQty = new Map(freshBatches.map(b => [b.id, num(b.quantity)]));
            const productOut = new Map<string, number>();
            for (const l of comp.lines) {
                const left = roundQty(Math.max(0, (batchQty.get(l.batchDocId) ?? 0) - l.returnQty));
                batchQty.set(l.batchDocId, left);
                if (l.productId) productOut.set(l.productId, (productOut.get(l.productId) ?? 0) + l.returnQty);
                movements.push({
                    productId: l.productId, productName: l.productName, batchNumber: l.batchNumber,
                    // Recorded as a purchase with a negative quantity, so the Stock Report
                    // (opening + purchases − sales = remaining) nets it off purchases and
                    // keeps balancing without knowing a new movement type.
                    qtyIn: -l.returnQty, qtyOut: 0, remainingBatchQty: left, remainingStock: left,
                    type: 'purchase', sourceType: 'Purchase Return', purchaseReturn: true,
                    sourceId: newNoteRef.id, sourceNumber: noteNumber, supplierName: bill.supplierName || '', date: noteDate,
                });
            }
            for (const l of comp.lines) {
                tx.update(getTenantDoc(db, tenantId, 'inventoryBatches', l.batchDocId), { quantity: batchQty.get(l.batchDocId) ?? 0, updatedAt: serverTimestamp() });
            }
            productSnaps.forEach(snap => {
                if (!snap.exists()) return;
                const current = num((snap.data() as { loosePieces?: number }).loosePieces);
                tx.update(getTenantDoc(db, tenantId, 'products', snap.id), {
                    loosePieces: roundQty(Math.max(0, current - (productOut.get(snap.id) ?? 0))),
                    updatedAt: serverTimestamp(),
                });
            });
        }

        // 4) The debit-note counter.
        tx.set(counterRef, { lastNumber: seq }, { merge: true });

        result = { note: { id: newNoteRef.id, ...note }, computation: comp };
    });

    const done = result as SubmitDebitNoteResult | null;
    if (!done) throw new Error('Could not save the debit note. Please try again.');

    // Best-effort follow-ups: neither can undo or block the saved note.
    Promise.all(movements.map(m => addDoc(getTenantCollection(db, tenantId, 'stockMovements'), { ...m, createdAt: serverTimestamp() })))
        .catch(err => console.error('[stockMovements] Failed to record purchase return:', err));
    await syncSupplierTotals(db, tenantId, expectedSupplierId)
        .catch(err => console.error('Ledger sync failed (debit note already saved):', err));

    return done;
}
