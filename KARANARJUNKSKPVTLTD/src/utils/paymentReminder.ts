/**
 * Payment reminder helpers: how old a bill is, what the message says about it,
 * and which WhatsApp number it goes to. Pure: no Firestore, no React.
 *
 * Days are counted between India calendar days ('YYYY-MM-DD'), so a bill dated
 * today is 0 days old at any hour and in any browser time zone.
 */
import { erpDateKey, erpRecordDate } from './dateRanges';

export interface DatedBill { invoiceDate: string; dueDate?: unknown }

/** Days since the due date (or the invoice date when there is none). Negative = not due yet; null = no usable date. */
export function billAgeDays(bill: DatedBill, today: string = erpDateKey()): number | null {
    const from = erpRecordDate(bill.dueDate) ?? erpRecordDate(bill.invoiceDate);
    return from ? Math.round((Date.parse(today) - Date.parse(from)) / 86_400_000) : null;
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

/** The line of the reminder that says how late the bill is ('' when no date is known). */
export function billAgeText(bill: DatedBill, today?: string): string {
    const age = billAgeDays(bill, today);
    if (age === null) return '';
    if (!erpRecordDate(bill.dueDate)) return `Invoice age: ${days(Math.max(0, age))}.`;
    if (age > 0) return `Overdue by ${days(age)}.`;
    return age === 0 ? 'Due today.' : `Due in ${days(-age)}.`;
}

/**
 * The number for a wa.me link (91 + 10 digits), or null when it is not an Indian
 * mobile number. Accepts +91, 91 and 0 prefixes, spaces and dashes.
 */
export function whatsappNumber(raw: unknown): string | null {
    const digits = String(raw ?? '').replace(/\D/g, '');
    const m = /^(?:0|91|0091)?([6-9]\d{9})$/.exec(digits);
    return m ? `91${m[1]}` : null;
}
