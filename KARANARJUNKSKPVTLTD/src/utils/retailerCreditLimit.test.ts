import { describe, expect, it } from 'vitest';
import { evaluateCreditLimit, parseCreditLimitInput, projectRetailerOutstanding, readCreditSettings } from './retailerCreditLimit';

describe('Retailer credit', () => {
    const hard = { creditLimit: 100, creditLimitType: 'hard' } as const;
    const proposed = { grandTotal: 100, status: 'confirmed', upfrontPayment: 0 };
    it('distinguishes blank, zero and invalid amounts', () => {
        expect(parseCreditLimitInput(' ')).toEqual({ valid: true, value: null });
        expect(parseCreditLimitInput('0')).toEqual({ valid: true, value: 0 });
        expect(parseCreditLimitInput('1,23,456.78')).toEqual({ valid: true, value: 123456.78 });
        for (const raw of ['1,2', '-1', '0.001', '1e4', '100000000001', 'Infinity'])
            expect(parseCreditLimitInput(raw).valid).toBe(false);
        expect(readCreditSettings({ ...hard, creditLimit: false })).toBeNull();
    });
    it('blocks only increases over the limit at paise precision', () => {
        expect(evaluateCreditLimit(hard, 0, 100.000001).blocks).toBe(false);
        expect(evaluateCreditLimit(hard, 0, 100.01).blocks).toBe(true);
        expect(evaluateCreditLimit(hard, 200, 150).blocks).toBe(false);
        expect(evaluateCreditLimit({ ...hard, creditLimitType: 'soft' }, 100, 101)).toMatchObject({ warns: true, blocks: false });
    });
    it('nets returns, cancelled bills, advances and cash exactly once', () => {
        const orders = [
            { id: 'a', invoiceType: 'B2B_GST', grandTotal: 80, returnTotal: 30 },
            { id: 'b', grandTotal: 500, status: 'cancelled' },
        ];
        expect(projectRetailerOutstanding(orders, [{ amount: 70 }], proposed)).toEqual({ current: 0, projected: 80 });
        expect(projectRetailerOutstanding(orders, [], { ...proposed, upfrontPayment: 100 }).projected).toBe(50);
        expect(projectRetailerOutstanding(orders, [{ orderId: 'a', source: 'b2b_invoice_cash', amount: 80 }],
            { ...proposed, editingOrderId: 'a' })).toEqual({ current: 0, projected: 70 });
    });
});
