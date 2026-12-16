import { describe, expect, it } from 'vitest';
import {
    computeValueCredit, invoiceCreditableValue, lineBilledValue, lineCreditableValue, lineCreditedSoFar, spreadPercent,
    valueCreditBlocker, type CreditableInvoice,
} from './b2bValueCreditNote';
import { b2bInvoiceBalance, computeB2BReturn } from './b2bSalesReturn';

/** Two lines, GST-inclusive: 10 × ₹1,050 at 5% and 5 × ₹2,360 at 18%. Total ₹22,300. */
const invoice = (extra: Partial<CreditableInvoice> = {}): CreditableInvoice => ({
    id: 'inv-1',
    orderNumber: 'B2B-0001',
    invoiceType: 'B2B_GST',
    retailerId: 'r1',
    retailerName: 'Kisan Agro',
    grandTotal: 22300,
    amountPaid: 0,
    lineItems: [
        { productId: 'urea', itemDescription: 'Urea 45kg', gstPct: 5, quantity: 10, rate: 1050, grossAmount: 10500, per: 'bag' },
        { productId: 'pest', itemDescription: 'Pesticide 1L', gstPct: 18, quantity: 5, rate: 2360, grossAmount: 11800, per: 'bottle' },
    ],
    ...extra,
});

describe('valueCreditBlocker', () => {
    it('allows a live B2B GST invoice linked to a retailer', () => {
        expect(valueCreditBlocker(invoice())).toBeNull();
    });

    it('refuses POS bills, deleted, cancelled and unlinked invoices', () => {
        expect(valueCreditBlocker(invoice({ invoiceType: undefined }))).toMatch(/B2B GST invoice/);
        expect(valueCreditBlocker(invoice({ deleted: true }))).toMatch(/deleted/);
        expect(valueCreditBlocker(invoice({ status: 'Cancelled' }))).toMatch(/cancelled/);
        expect(valueCreditBlocker(invoice({ retailerId: '' }))).toMatch(/not linked/);
        expect(valueCreditBlocker(invoice({ lineItems: [] }))).toMatch(/no line items/);
    });
});

describe('what can be credited', () => {
    it('starts at the billed value of each line', () => {
        const inv = invoice();
        expect(lineBilledValue(inv.lineItems![0])).toBe(10500);
        expect(lineCreditableValue(inv, 0)).toBe(10500);
        expect(lineCreditableValue(inv, 1)).toBe(11800);
        expect(invoiceCreditableValue(inv)).toBe(22300);
    });

    it('comes down by goods already returned and by earlier value credits', () => {
        // 2 bags returned (₹2,100) and ₹500 credited earlier on line 0.
        const inv = invoice({ returnedQty: { 0: 2 }, creditedValue: { 0: 500 }, returnTotal: 2600 });
        expect(lineCreditedSoFar(inv, 0)).toBe(2600);
        expect(lineCreditableValue(inv, 0)).toBe(7900);
        expect(lineCreditableValue(inv, 1)).toBe(11800);
        expect(invoiceCreditableValue(inv)).toBe(19700);
    });

    it('is never more than what is left of the invoice', () => {
        // Old data: returnTotal says ₹22,000 is gone although no line shows it.
        expect(lineCreditableValue(invoice({ returnTotal: 22000 }), 1)).toBe(300);
    });

    it('spreads a percentage over every line', () => {
        expect(spreadPercent(invoice(), 10)).toEqual([{ lineIdx: 0, amount: 1050 }, { lineIdx: 1, amount: 1180 }]);
    });
});

describe('computeValueCredit', () => {
    it('splits each credit into taxable value and GST at the line rate', () => {
        const comp = computeValueCredit(invoice(), [{ lineIdx: 0, amount: 1050 }, { lineIdx: 1, amount: 1180 }]);
        expect(comp.returnTotal).toBe(2230);
        expect(comp.taxable).toBe(2000);
        expect(comp.totalTax).toBe(230);
        expect(comp.cgst + comp.sgst).toBe(230);
        expect(comp.lines).toEqual([
            expect.objectContaining({ lineIdx: 0, productName: 'Urea 45kg', gstPct: 5, amount: 1050, taxable: 1000, tax: 50, returnQty: 0, unitValue: 0, lineValue: 10500 }),
            expect.objectContaining({ lineIdx: 1, productName: 'Pesticide 1L', gstPct: 18, amount: 1180, taxable: 1000, tax: 180 }),
        ]);
        expect(comp.nextCreditedValue).toEqual({ 0: 1050, 1: 1180 });
    });

    it('adds to credits given earlier and skips lines left blank', () => {
        const comp = computeValueCredit(invoice({ creditedValue: { 0: 500 }, returnTotal: 500 }), [{ lineIdx: 0, amount: 250 }, { lineIdx: 1, amount: 0 }]);
        expect(comp.lines).toHaveLength(1);
        expect(comp.nextCreditedValue).toEqual({ 0: 750 });
    });

    it('refuses more than a line has left, a repeated line and an empty note', () => {
        expect(() => computeValueCredit(invoice(), [{ lineIdx: 0, amount: 10500.5 }])).toThrow(/Only ₹10500 is left/);
        expect(() => computeValueCredit(invoice({ creditedValue: { 0: 10000 }, returnTotal: 10000 }), [{ lineIdx: 0, amount: 501 }])).toThrow(/Only ₹500 is left/);
        expect(() => computeValueCredit(invoice(), [{ lineIdx: 0, amount: 10 }, { lineIdx: 0, amount: 10 }])).toThrow(/twice/);
        expect(() => computeValueCredit(invoice(), [{ lineIdx: 0, amount: 0 }])).toThrow(/at least one item/);
        expect(() => computeValueCredit(invoice(), [{ lineIdx: 7, amount: 10 }])).toThrow(/no longer matches/);
    });

    it('can credit a whole invoice but not a rupee more', () => {
        const comp = computeValueCredit(invoice(), [{ lineIdx: 0, amount: 10500 }, { lineIdx: 1, amount: 11800 }]);
        expect(comp.returnTotal).toBe(22300);
        const credited = invoice({ creditedValue: comp.nextCreditedValue, returnTotal: comp.returnTotal });
        expect(() => computeValueCredit(credited, [{ lineIdx: 0, amount: 1 }])).toThrow(/Only ₹0 is left/);
    });
});

describe('with the existing B2B return flow', () => {
    it('lowers what the retailer owes for the invoice, like a sales return', () => {
        const comp = computeValueCredit(invoice({ amountPaid: 5000 }), [{ lineIdx: 0, amount: 1050 }]);
        const after = b2bInvoiceBalance(invoice({ amountPaid: 5000 }), comp.returnTotal);
        expect(after).toMatchObject({ invoiceTotal: 22300, returned: 1050, netTotal: 21250, paid: 5000, outstanding: 16250 });
    });

    it('leaves the goods-return quantities alone and caps a later return at what is left', () => {
        const comp = computeValueCredit(invoice(), [{ lineIdx: 1, amount: 11800 }]);
        const credited = invoice({ creditedValue: comp.nextCreditedValue, returnTotal: comp.returnTotal });
        // All 10 bags of line 0 can still come back, for exactly what is left of the invoice.
        const ret = computeB2BReturn(credited, [{ lineIdx: 0, returnQty: 10 }]);
        expect(ret.returnTotal).toBe(10500);
        expect(comp.returnTotal + ret.returnTotal).toBe(22300);
    });
});
