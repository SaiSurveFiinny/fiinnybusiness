import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { receivables } from './receivables';
import { computeRetailerFinancials } from './retailerFinancials';

const fixture = JSON.parse(readFileSync(new URL('../../tests/fixtures/receivables.json', import.meta.url), 'utf8'));
const payments = new Map<string, number>(Object.entries(fixture.payments));

it('reconciles partner, Khata and unlinked balances without transferring credit', () => {
    const totals = receivables(fixture.orders, payments);
    expect(totals).toEqual({
        partnerDue: 14672, posDue: 400, unlinkedDue: 4492, partnerCredit: 2503,
        retailerOutstanding: 19564, linkedSales: 43609, unlinkedSales: 4492,
        unlinkedBills: ['B2B-1', 'B2B-2'],
    });
    const partner = computeRetailerFinancials(fixture.orders.filter(
        (o: { retailerId?: string }) => o.retailerId === 'a'), [{ amount: payments.get('a') }]);
    expect(partner).toMatchObject({ totalSales: 8822, totalPaid: 8750, outstanding: 72 });
    const updated = receivables(fixture.orders, new Map(payments).set('a', 8770));
    expect(updated.retailerOutstanding).toBe(19544);
});

it('counts just the remaining amount on an unlinked partial return', () => {
    const totals = receivables([{ orderNumber: 'B2B-3', grandTotal: 800,
        amountPaid: 125.25, returnTotal: 400 }], new Map());
    expect(totals.unlinkedDue).toBe(274.75);
    expect(totals.unlinkedSales).toBe(400);
});
