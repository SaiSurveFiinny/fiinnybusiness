import { describe, expect, it } from 'vitest';
import {
    batchForLine, billDebitableValue, billLineFigures, billNumber, billTotal, computeDebitNote, debitNoteBlocker,
    formatDebitNoteNumber, lineDebitableValue, lineDebitedSoFar, lineReturnableQty,
    type BillBatch, type PurchaseBill,
} from './supplierDebitNote';

/** 100 bags at ₹240 + 5% and 30 bottles at ₹1,000 + 18%. Bill total ₹60,600. */
const bill = (extra: Partial<PurchaseBill> = {}): PurchaseBill => ({
    id: 'pinv1',
    supplierId: 'sup1',
    supplierName: 'IFFCO Depot Nashik',
    supplierInvoiceNumber: 'INV-48',
    internalPurchaseId: 'PUR-0001',
    invoiceDate: '2026-12-01',
    netAmount: 60600,
    lines: [
        { productId: 'urea', productName: 'Urea 45kg', batchNumber: 'U-01', gstPct: 5, rateWithoutGst: 240, quantity: 100, amountWithoutGst: 24000, gstAmount: 1200, finalAmount: 25200 },
        { productId: '', productName: 'Pesticide 1L', batchNumber: 'P-01', gstPct: 18, rateWithoutGst: 1000, quantity: 30, amountWithoutGst: 30000, gstAmount: 5400, finalAmount: 35400 },
    ],
    ...extra,
});

const BATCHES: BillBatch[] = [
    { id: 'urea_U-01_pinv1', productId: 'urea', productName: 'Urea 45kg', batchNumber: 'U-01', quantity: 60 },
    { id: 'pest_P-01_pinv1', productId: 'pest', productName: ' pesticide  1l ', batchNumber: 'P-01', quantity: 30 },
];

describe('bill figures', () => {
    it('reads what each line was billed at', () => {
        expect(billLineFigures(bill().lines![0])).toEqual({ qty: 100, rate: 240, gstPct: 5, taxable: 24000, gst: 1200, total: 25200 });
        // Older bills without the saved amounts: worked out from rate × qty.
        expect(billLineFigures({ gstPct: 18, rateWithoutGst: 1000, quantity: 2 })).toMatchObject({ taxable: 2000, gst: 360, total: 2360 });
    });

    it('uses the ledger total (netAmount), else the sum of the lines', () => {
        expect(billTotal(bill())).toBe(60600);
        expect(billTotal(bill({ netAmount: undefined }))).toBe(60600);
        expect(billNumber(bill())).toBe('INV-48');
        expect(billNumber(bill({ supplierInvoiceNumber: '' }))).toBe('PUR-0001');
    });

    it('numbers debit notes DN-0001, DN-0002…', () => {
        expect(formatDebitNoteNumber(1)).toBe('DN-0001');
        expect(formatDebitNoteNumber(123)).toBe('DN-0123');
    });
});

describe('debitNoteBlocker', () => {
    it('needs a live bill linked to a supplier, with lines', () => {
        expect(debitNoteBlocker(bill())).toBeNull();
        expect(debitNoteBlocker(bill({ deleted: true }))).toMatch(/deleted/);
        expect(debitNoteBlocker(bill({ supplierId: null }))).toMatch(/not linked/);
        expect(debitNoteBlocker(bill({ lines: [] }))).toMatch(/no line items/);
    });
});

describe('what is left to debit', () => {
    it('starts at the billed quantity and value', () => {
        expect(lineReturnableQty(bill(), 0)).toBe(100);
        expect(lineDebitableValue(bill(), 1)).toBe(35400);
        expect(billDebitableValue(bill())).toBe(60600);
    });

    it('comes down by earlier returns and value debits', () => {
        // 10 bags returned (₹2,520) and ₹500 debited by value on line 0.
        const b = bill({ debitedQty: { 0: 10 }, debitedValue: { 0: 500 }, debitNoteTotal: 3020 });
        expect(lineReturnableQty(b, 0)).toBe(90);
        expect(lineDebitedSoFar(b, 0)).toBe(3020);
        expect(lineDebitableValue(b, 0)).toBe(22180);
        expect(billDebitableValue(b)).toBe(57580);
    });
});

describe('batchForLine', () => {
    it('finds the batch a line created by product name and batch number, ignoring case and spacing', () => {
        expect(batchForLine(bill().lines![1], BATCHES)?.id).toBe('pest_P-01_pinv1');
        expect(batchForLine({ productName: 'Urea 45kg', batchNumber: 'U-99' }, BATCHES)).toBeUndefined();
    });
});

describe('computeDebitNote — goods returned', () => {
    it('values returned units at what they were billed, GST included', () => {
        const comp = computeDebitNote(bill(), 'goods', [{ lineIdx: 0, qty: 10 }, { lineIdx: 1, qty: 2 }], BATCHES);
        expect(comp.lines).toEqual([
            expect.objectContaining({ lineIdx: 0, productId: 'urea', batchDocId: 'urea_U-01_pinv1', returnQty: 10, taxable: 2400, gst: 120, amount: 2520 }),
            // The bill line had no product id (new product at the time): it comes from the stock batch.
            expect.objectContaining({ lineIdx: 1, productId: 'pest', batchDocId: 'pest_P-01_pinv1', returnQty: 2, taxable: 2000, gst: 360, amount: 2360 }),
        ]);
        expect(comp).toMatchObject({ kind: 'goods', taxableAmount: 4400, gstAmount: 480, totalAmount: 4880 });
        expect(comp.nextDebitedQty).toEqual({ 0: 10, 1: 2 });
        expect(comp.nextDebitedValue).toEqual({});
    });

    it('cannot return more than was billed, more than is left, or more than is in stock', () => {
        expect(() => computeDebitNote(bill(), 'goods', [{ lineIdx: 1, qty: 31 }], BATCHES)).toThrow(/Only 30 left to return/);
        expect(() => computeDebitNote(bill({ debitedQty: { 1: 25 } }), 'goods', [{ lineIdx: 1, qty: 6 }], BATCHES)).toThrow(/Only 5 left to return/);
        // 100 bags billed, 40 already sold: only 60 are in the batch.
        expect(() => computeDebitNote(bill(), 'goods', [{ lineIdx: 0, qty: 61 }], BATCHES)).toThrow(/Only 60 of this batch is still in stock/);
    });

    it('needs the stock batch of the line', () => {
        expect(() => computeDebitNote(bill(), 'goods', [{ lineIdx: 0, qty: 1 }], [])).toThrow(/stock batch .* was not found/);
    });

    it('takes exactly what is left of a line when everything left goes back', () => {
        // ₹500 was debited by value earlier; returning all 30 bottles takes the remaining ₹34,900.
        const b = bill({ debitedValue: { 1: 500 }, debitNoteTotal: 500 });
        const comp = computeDebitNote(b, 'goods', [{ lineIdx: 1, qty: 30 }], BATCHES);
        expect(comp.totalAmount).toBe(34900);
    });
});

describe('computeDebitNote — value only', () => {
    it('splits the typed amount into taxable value and GST and moves no stock', () => {
        const comp = computeDebitNote(bill(), 'value', [{ lineIdx: 0, amount: 1050 }, { lineIdx: 1, amount: 1180 }]);
        expect(comp.lines).toEqual([
            expect.objectContaining({ lineIdx: 0, returnQty: 0, batchDocId: '', taxable: 1000, gst: 50, amount: 1050 }),
            expect.objectContaining({ lineIdx: 1, returnQty: 0, batchDocId: '', taxable: 1000, gst: 180, amount: 1180 }),
        ]);
        expect(comp).toMatchObject({ kind: 'value', taxableAmount: 2000, gstAmount: 230, totalAmount: 2230 });
        expect(comp.nextDebitedValue).toEqual({ 0: 1050, 1: 1180 });
        expect(comp.nextDebitedQty).toEqual({});
    });

    it('refuses more than a line has left, a repeated line and an empty note', () => {
        expect(() => computeDebitNote(bill(), 'value', [{ lineIdx: 0, amount: 25201 }])).toThrow(/Only ₹25200 is left/);
        expect(() => computeDebitNote(bill(), 'value', [{ lineIdx: 0, amount: 5 }, { lineIdx: 0, amount: 5 }])).toThrow(/twice/);
        expect(() => computeDebitNote(bill(), 'value', [{ lineIdx: 0, amount: 0 }])).toThrow(/at least one item/);
        expect(() => computeDebitNote(bill(), 'goods', [{ lineIdx: 0, qty: 0 }], BATCHES)).toThrow(/return quantity/);
    });

    it('can never take a bill below zero across several notes', () => {
        const first = computeDebitNote(bill(), 'value', [{ lineIdx: 0, amount: 25200 }, { lineIdx: 1, amount: 35400 }]);
        expect(first.totalAmount).toBe(60600);
        const after = bill({ debitedValue: first.nextDebitedValue, debitNoteTotal: first.totalAmount });
        expect(() => computeDebitNote(after, 'value', [{ lineIdx: 0, amount: 1 }])).toThrow(/Only ₹0 is left/);
    });
});
