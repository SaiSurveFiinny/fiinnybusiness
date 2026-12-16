import { describe, expect, it } from 'vitest';
import { sortZipBills, taxBillsInPeriod, zipBillsById, zipEntryName, type ZipBill } from './gstInvoiceZip';
import type { RegisterOrder, RegisterSource } from './gstr1';

const order = (id: string, data: Record<string, unknown>): RegisterSource<RegisterOrder> => ({ id, data: data as RegisterOrder });

const ORDERS = [
    order('a', { orderNumber: 'B2B-0002', invoiceType: 'B2B_GST', invoiceDate: '2026-12-05', retailerName: 'Kisan Agro' }),
    order('b', { orderNumber: 'KA-0010', invoiceDate: '2026-12-04', retailerName: 'Ramesh Patil' }),
    order('c', { orderNumber: 'KA-0002', invoiceDate: '2026-12-04', retailerName: '' }),
    order('d', { orderNumber: 'SO-0001', invoiceDate: '2026-12-06', retailerName: 'Sales order, not a bill' }),
    order('e', { orderNumber: 'KA-0011', invoiceDate: '2026-12-07', source: 'khata' }),
    order('f', { orderNumber: 'ORD-0001', invoiceDate: '2026-12-07', type: 'b2b_self_serve' }),
    order('g', { orderNumber: 'B2B-0003', invoiceType: 'B2B_GST', invoiceDate: '2026-12-08', status: 'cancelled' }),
    order('h', { orderNumber: 'B2B-0004', invoiceType: 'B2B_GST', invoiceDate: '2026-12-09', deleted: true }),
    order('i', { orderNumber: 'B2B-0001', invoiceType: 'B2B_GST', invoiceDate: '2026-11-30', retailerName: 'Last month' }),
];

describe('taxBillsInPeriod', () => {
    it('keeps live tax bills of the period, oldest first, numbers in natural order', () => {
        const bills = taxBillsInPeriod(ORDERS, '2026-12-01', '2026-12-31');
        expect(bills.map(b => b.id)).toEqual(['c', 'b', 'a']);
    });

    it('leaves out sales orders, khata entries, portal orders, cancelled and deleted bills', () => {
        const ids = taxBillsInPeriod(ORDERS, '2026-01-01', '2026-12-31').map(b => b.id);
        expect(ids).toEqual(['i', 'c', 'b', 'a']);
    });

    it('carries the document id and its fields', () => {
        const [first] = taxBillsInPeriod(ORDERS, '2026-11-01', '2026-11-30');
        expect(first).toMatchObject({ id: 'i', orderNumber: 'B2B-0001', retailerName: 'Last month' });
    });
});

describe('zipBillsById', () => {
    it('returns the asked bills in date order and skips unknown ids', () => {
        expect(zipBillsById(ORDERS, ['a', 'c', 'missing']).map(b => b.id)).toEqual(['c', 'a']);
    });
});

describe('sortZipBills', () => {
    it('does not change the list it is given', () => {
        const list = [{ id: '2', orderNumber: 'KA-2', invoiceDate: '2026-12-02' }, { id: '1', orderNumber: 'KA-1', invoiceDate: '2026-12-01' }] as ZipBill[];
        expect(sortZipBills(list).map(b => b.id)).toEqual(['1', '2']);
        expect(list.map(b => b.id)).toEqual(['2', '1']);
    });
});

describe('zipEntryName', () => {
    it('puts B2B invoices and counter bills in their own folders', () => {
        expect(zipEntryName({ id: 'a', orderNumber: 'B2B-0002', invoiceType: 'B2B_GST', retailerName: 'Kisan Agro' } as ZipBill))
            .toBe('B2B Invoices/B2B-0002 - Kisan Agro.pdf');
        expect(zipEntryName({ id: 'b', orderNumber: 'KA-0010', retailerName: 'Ramesh Patil' } as ZipBill))
            .toBe('B2C Bills/KA-0010 - Ramesh Patil.pdf');
    });

    it('names a counter bill with no customer as walk-in and keeps the name file-safe', () => {
        expect(zipEntryName({ id: 'c', orderNumber: 'KA-0002' } as ZipBill)).toBe('B2C Bills/KA-0002 - Walk-in Customer.pdf');
        expect(zipEntryName({ id: 'd', orderNumber: 'SIPL/26-27/249', invoiceType: 'B2B_GST', retailerName: 'A/B: Traders' } as ZipBill))
            .toBe('B2B Invoices/SIPL-26-27-249 - A-B- Traders.pdf');
    });
});
