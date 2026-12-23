import { describe, expect, it } from 'vitest';
import { billAgeDays, billAgeText, whatsappNumber } from './paymentReminder';

const today = '2026-12-22';

describe('payment reminders', () => {
    it('counts whole India days: a bill dated today is 0 days old, not -1', () => {
        expect(billAgeDays({ invoiceDate: today }, today)).toBe(0);
        expect(billAgeDays({ invoiceDate: '2026-12-21' }, today)).toBe(1);
        expect(billAgeDays({ invoiceDate: '2026-11-22' }, today)).toBe(30);
        expect(billAgeDays({ invoiceDate: '' }, today)).toBeNull();
    });
    it('uses the due date when there is one, and never calls a future bill due today', () => {
        const bill = (dueDate: string) => ({ invoiceDate: '2026-12-01', dueDate });
        expect(billAgeText(bill('2026-12-27'), today)).toBe('Due in 5 days.');
        expect(billAgeText(bill(today), today)).toBe('Due today.');
        expect(billAgeText(bill('2026-12-21'), today)).toBe('Overdue by 1 day.');
        expect(billAgeText({ invoiceDate: '2026-12-12' }, today)).toBe('Invoice age: 10 days.');
        expect(billAgeText({ invoiceDate: '' }, today)).toBe('');
    });
    it('never doubles the country code and rejects numbers that are not mobiles', () => {
        for (const raw of ['9874563212', '+91 98745 63212', '919874563212', '09874563212', '98745-63212'])
            expect(whatsappNumber(raw)).toBe('919874563212');
        for (const raw of ['', null, '12345', '0253 2345678', '98745632123'])
            expect(whatsappNumber(raw)).toBeNull();
    });
});
