import { describe, expect, it } from 'vitest';
import { billBalance, customerBooks, customerResolver } from './customerLedger';

const a = { id: 'a', channel: 'pos', name: 'Sam', number: '9876543210' };
const b = { ...a, id: 'b', number: '9876543211' };

describe('Customer book', () => {
    it('resolves a bill once, using a link before phone and an unambiguous name last', () => {
        const resolve = customerResolver([a, b]);
        expect(resolve({ retailerName: 'Sam' })).toBeUndefined();
        expect(resolve({ retailerName: 'Sam', phoneNumber: '+91 98765 43210' })).toBe(a);
        expect(resolve({ retailerId: 'b', phoneNumber: a.number })).toBe(b);
        expect(resolve({ retailerId: 'deleted', phoneNumber: a.number })).toBeUndefined();
        expect(resolve({ orderNumber: 'SIPL/26-27/012', retailerId: 'a' })).toBeUndefined();
    });
    it('keeps the original unlinked history after editing a contact', () => {
        const c = { ...a, name: 'Renamed', number: '9876543212', previousContacts: [a] };
        const bills = Array.from({length: 501}, (_, i) => ({ id: String(i), retailerName: 'Sam', grandTotal: 10 }));
        const book = customerBooks([c], [...bills, { ...bills[0], status: ' Cancelled ' },
            { ...bills[1], deleted: true }]).books.get('a')!;
        expect(book.outstanding).toBe(5010);
        expect(book.orders[0].paymentStatus).toBe('Pending');
    });
    it('keeps unresolved dues separate from named accounts', () => {
        const result = customerBooks([a, b], [{ id: 'old', retailerName: 'Sam', grandTotal: 200, amountPaid: 50 }]);
        expect(result.unassignedDue).toBe(150);
        expect(result.unassigned.map(o => o.id)).toEqual(['old']);
        expect(result.books.get(a.id)?.outstanding).toBe(0);
    });
    it('nets a wholesale credit note once while preserving the invoice status', () => {
        const { books } = customerBooks([{ id: 'partner' }], [{
            id: 'bill', retailerId: 'partner', invoiceType: 'B2B_GST', grandTotal: 500, returnTotal: 100, amountPaid: 400,
        }]);
        expect(books.get('partner')?.totalSales).toBe(400);
        expect(books.get('partner')?.orders[0].paymentStatus).toBe('Paid');
    });
    it('applies returns before resolving status and respects explicit zero', () => {
        const order = { grandTotal: 100, returnTotal: 20, paidAmount: 80, paymentStatus: 'Pending' };
        expect(billBalance(order)).toEqual({ total: 80, paid: 80, outstanding: 0, paymentStatus: 'Paid' });
        expect(billBalance({ ...order, amountPaid: 0 }).paymentStatus).toBe('Pending');
        expect(billBalance({ grandTotal: 100, creditAmount: 30, returnTotal: 10 })).toEqual({
            total: 90, paid: 70, outstanding: 20, paymentStatus: 'Partial',
        });
    });
});
