import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { netSalesFigures } from './billFigures';
import { erpRecordDate } from './dateRanges';
import { netSaleLine, resolveOnlineAmount, resolveSalesBill, type RawSalesOrder } from './salesReport';

const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/analytics-bills.json', import.meta.url), 'utf8'));

describe('ERP sales analytics parity', () => {
    for (const { id, order, expected } of fixture.bills) {
        it(id, () => {
            const bill = resolveSalesBill(id, order as RawSalesOrder);
            expect(bill && {
                channel: bill.channel === 'sale_b2b' ? 'b2b' : 'pos',
                date: bill.date,
                gross: bill.billAmount,
                net: bill.netSales,
                applied: bill.appliedPaid,
                paid: bill.amountPaid,
                outstanding: bill.outstanding,
                state: { cash: 'paid', returned: 'returned', credit: 'pending', partial: 'partial' }[bill.paymentType],
            }).toEqual(expected);
        });
    }

    it('removes only returned GST from a mixed-rate invoice', () => {
        const order = {
            grandTotal: 341, taxableValue: 300, totalTax: 41,
            lineItems: [
                { quantity: 1, grossAmount: 105, gstPct: 5 },
                { quantity: 2, grossAmount: 236, gstPct: 18 },
            ],
            returnedQty: { '1': 1 }, returnTotal: 118, invoiceDate: '2026-12-10',
        };
        const bill = resolveSalesBill('mixed', order)!;
        expect(bill.netSales).toBe(223);
        expect(netSaleLine(bill, order.returnedQty, 0, 1, 105)).toEqual({ qty: 1, amount: 105 });
        expect(netSaleLine(bill, order.returnedQty, 1, 2, 236)).toEqual({ qty: 1, amount: 118 });
        expect(netSaleLine(bill, undefined, 0, 3, 341)).toEqual({ qty: 3, amount: 223 });
        expect(netSalesFigures(order, bill)).toEqual({ taxable: 200, totalTax: 23 });
        expect(netSalesFigures(order, { ...bill, netSales: 0 })).toEqual({ taxable: 0, totalTax: 0 });
        expect(netSalesFigures({ ...order, returnedQty: undefined }, { ...bill, netSales: 170.5 }))
            .toEqual({ taxable: 150, totalTax: 20.5 });
    });

    it('nets online returns even if the original order is marked paid', () => {
        expect(resolveOnlineAmount({ amount: 320, returnTotal: 120, paymentStatus: 'Paid' })).toBe(200);
        expect(resolveOnlineAmount({ amount: 320, status: 'refunded' })).toBe(0);
    });

    it('uses the online order editor amount and ERP calendar day', () => {
        const { order, expected } = fixture.online;
        expect(resolveOnlineAmount(order)).toBe(expected.gross);
        expect(erpRecordDate(order.createdAt)).toBe(expected.date);
    });
});
