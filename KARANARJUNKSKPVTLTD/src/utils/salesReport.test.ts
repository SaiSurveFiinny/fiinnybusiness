import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { erpRecordDate } from './dateRanges';
import { resolveOnlineAmount, resolveSalesBill, type RawSalesOrder } from './salesReport';

const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/analytics-bills.json', import.meta.url), 'utf8'));

describe('ERP sales analytics parity', () => {
    for (const { id, order, expected } of fixture.bills) {
        it(id, () => {
            const bill = resolveSalesBill(id, order as RawSalesOrder);
            expect(bill && {
                channel: bill.channel === 'sale_b2b' ? 'b2b' : 'pos',
                date: bill.date,
                gross: bill.billAmount,
                paid: bill.amountPaid,
                outstanding: bill.outstanding,
                state: { cash: 'paid', credit: 'pending', partial: 'partial' }[bill.paymentType],
            }).toEqual(expected);
        });
    }

    it('uses the online order editor amount and ERP calendar day', () => {
        const { order, expected } = fixture.online;
        expect(resolveOnlineAmount(order)).toBe(expected.gross);
        expect(erpRecordDate(order.createdAt)).toBe(expected.date);
    });
});
