/**
 * Search, filters and sort for POS Billing → Customers → Customer Profiles.
 *
 * The page's table and all three exports read the one list `selectCustomers`
 * returns, so what is exported is always what is shown, in the same order.
 * Nothing here calculates money: every figure comes from the customer books
 * (customerLedger.customerBooks + live partner payments) the page already uses.
 *
 * Date range = "bought in period": a customer is kept when at least one of their
 * live bills is dated inside the range. Their figures stay lifetime figures.
 * Bill days are `salesReportDate` keys (India calendar day, 'YYYY-MM-DD'), so the
 * presets take "today" on the same calendar (erpDateKey) and compare as strings.
 */
import { erpDateKey } from './dateRanges';
import { dayInRange, resolveSalesReturnDateRange, type DayRange } from './salesReturnsFilter';

export type CustomerTypeFilter = 'all' | 'b2b' | 'pos';
export type CustomerSortKey = 'name' | 'totalSales' | 'outstanding' | 'lastOrder' | 'district';
export type SortDir = 'asc' | 'desc';
export type CustomerDatePreset = 'all' | 'today' | 'yesterday' | 'last7' | 'last30' | 'custom';

export interface ProfileCustomer {
    id: string;
    name?: string;
    number?: string;
    atPost?: string;
    taluka?: string;
    district?: string;
    channel?: string;
}

/** The slice of a customer book these filters read. */
export interface ProfileBook {
    totalSales: number;
    outstanding: number;
    lastOrder: string;
    orders: { invoiceDate: string }[];
}

export interface CustomerSelection {
    search: string;
    type: CustomerTypeFilter;
    district: string;
    range: DayRange | null;
    sortKey: CustomerSortKey;
    sortDir: SortDir;
}

/** Text sorts start A→Z; money and dates start with the largest / newest. */
export const defaultSortDir = (key: CustomerSortKey): SortDir =>
    key === 'name' || key === 'district' ? 'asc' : 'desc';

/** Inclusive day range for a preset, or null for no date filter. */
export function resolveCustomerDateRange(
    preset: CustomerDatePreset, customFrom: string, customTo: string, today: string = erpDateKey(),
): DayRange | null {
    // The shared resolver reads "today" as the UTC day of `now`; hand it the India day.
    return resolveSalesReturnDateRange(preset, customFrom, customTo, new Date(`${today}T00:00:00Z`));
}

const fold = (v: unknown) => String(v ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const digitsOf = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const PHONE_LIKE = /^[\d\s+\-().]+$/;

/**
 * Case-insensitive match on name, phone, village, taluka and district.
 * - Several words must each be found (in any of those fields): "patil dhule".
 * - A phone-like query matches the phone on its digits alone, so
 *   "98745 63212", "98745-632" and "+91 9874563212" all find 9874563212.
 */
export function matchesCustomerSearch(term: string, c: ProfileCustomer): boolean {
    const q = fold(term);
    if (!q) return true;
    if (PHONE_LIKE.test(q)) {
        let digits = digitsOf(q);
        if (digits.length > 10 && digits.startsWith('91')) digits = digits.slice(-10); // +91 / 91 prefix
        if (digits && digitsOf(c.number).includes(digits)) return true;
    }
    const haystack = [c.name, c.number, c.atPost, c.taluka, c.district].map(fold).join('\n');
    return q.split(' ').every(word => haystack.includes(word));
}

/**
 * District dropdown options, A→Z. Spellings that differ only in case or spacing
 * ("Dhule", "dhule ") are one option, matched the same way by `selectCustomers`.
 */
export function districtOptions(customers: ProfileCustomer[]): string[] {
    const byKey = new Map<string, string>();
    for (const c of customers) {
        const label = (c.district ?? '').trim().replace(/\s+/g, ' ');
        const key = label.toLowerCase();
        if (key && !byKey.has(key)) byKey.set(key, label);
    }
    return [...byKey.values()].sort((a, b) => a.localeCompare(b, 'en-IN', { sensitivity: 'base' }));
}

/** True when the customer has a live bill dated inside the range (always true with no range). */
export const boughtInRange = (book: ProfileBook | undefined, range: DayRange | null): boolean =>
    !range || !!book?.orders.some(o => dayInRange(o.invoiceDate, range));

/** The table's rows: filtered, then sorted. Customers without a value for the sort column go last. */
export function selectCustomers<C extends ProfileCustomer>(
    customers: C[], books: Map<string, ProfileBook>, s: CustomerSelection,
): C[] {
    const districtKey = (v?: string) => (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const district = districtKey(s.district);
    const rows = customers.filter(c => {
        if (s.type === 'pos' && c.channel !== 'pos') return false;
        if (s.type === 'b2b' && c.channel === 'pos') return false;
        if (district && districtKey(c.district) !== district) return false;
        if (!boughtInRange(books.get(c.id), s.range)) return false;
        return matchesCustomerSearch(s.search, c);
    });

    const dir = s.sortDir === 'asc' ? 1 : -1;
    const text = (a = '', b = '') => a.localeCompare(b, 'en-IN', { sensitivity: 'base', numeric: true });
    // [has a value, comparison]: blanks sink to the bottom in either direction.
    const compare = (a: C, b: C): [boolean, boolean, number] => {
        const fa = books.get(a.id), fb = books.get(b.id);
        switch (s.sortKey) {
            case 'name':        return [!!a.name?.trim(), !!b.name?.trim(), text(a.name?.trim(), b.name?.trim())];
            case 'district':    return [!!a.district?.trim(), !!b.district?.trim(), text(a.district?.trim(), b.district?.trim())];
            case 'totalSales':  return [true, true, (fa?.totalSales ?? 0) - (fb?.totalSales ?? 0)];
            case 'outstanding': return [true, true, (fa?.outstanding ?? 0) - (fb?.outstanding ?? 0)];
            case 'lastOrder':
            default:            return [!!fa?.lastOrder, !!fb?.lastOrder, (fa?.lastOrder ?? '').localeCompare(fb?.lastOrder ?? '')];
        }
    };
    return rows.sort((a, b) => {
        const [hasA, hasB, cmp] = compare(a, b);
        if (hasA !== hasB) return hasA ? -1 : 1;
        return dir * cmp || text(a.name, b.name) || a.id.localeCompare(b.id); // stable, predictable ties
    });
}

/** yyyy-mm-dd → '18 Dec 2026' (the calendar day as stored, in any time zone); '' → '—'. */
export function formatDayKey(day: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day || '');
    if (!m) return '—';
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
        .toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
