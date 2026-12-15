/**
 * Filters for the Sales Returns page (POS Billing → Sales Returns).
 *
 * Bill dates (`salesOrders.invoiceDate`) and return dates (`returns.returnDate`)
 * are both stored as 'YYYY-MM-DD' strings stamped at creation with
 * `new Date().toISOString().split('T')[0]` — POSPage, B2BInvoicePage,
 * ReturnsPage and b2bSalesReturnService all do this. "Today" is therefore taken
 * the same way (as getFinancialDateRange does), so a bill or return created just
 * now always falls under Today, and day ranges compare as plain strings.
 */

export type SalesReturnDateField = 'return' | 'bill';
export type SalesReturnDatePreset = 'all' | 'today' | 'yesterday' | 'last7' | 'last30' | 'custom';
export type SalesReturnTypeFilter = 'all' | 'b2b' | 'pos';

export interface DayRange { from: string; to: string } // inclusive 'YYYY-MM-DD' bounds

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/** The 'YYYY-MM-DD' day of a stored date string, else of its createdAt Timestamp; '' when neither is usable. */
export function isoDay(value: unknown, createdAt?: unknown): string {
  if (typeof value === 'string' && ISO_DAY.test(value)) return value.slice(0, 10);
  const ts = createdAt as { toDate?: () => Date } | null | undefined;
  const d = ts && typeof ts.toDate === 'function' ? ts.toDate() : null;
  return d && !isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
}

const shiftDay = (day: string, delta: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};

/**
 * The inclusive day range for a preset; null = no date filter (All Time, or a
 * Custom Range with neither date picked). A Custom Range with only one end set
 * is open on the other; reversed ends are swapped.
 */
export function resolveSalesReturnDateRange(
  preset: SalesReturnDatePreset, customFrom: string, customTo: string, now: Date = new Date(),
): DayRange | null {
  const today = now.toISOString().slice(0, 10);
  switch (preset) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const y = shiftDay(today, -1); return { from: y, to: y }; }
    case 'last7': return { from: shiftDay(today, -6), to: today };   // today + previous 6 days
    case 'last30': return { from: shiftDay(today, -29), to: today }; // today + previous 29 days
    case 'custom': {
      let from = ISO_DAY.test(customFrom) ? customFrom.slice(0, 10) : '';
      let to = ISO_DAY.test(customTo) ? customTo.slice(0, 10) : '';
      if (!from && !to) return null;
      if (from && to && from > to) [from, to] = [to, from];
      return { from: from || '0000-01-01', to: to || '9999-12-31' };
    }
    default: return null;
  }
}

/** True when there is no range, or the day is known and inside it (both ends inclusive). */
export const dayInRange = (day: string, range: DayRange | null): boolean =>
  !range || (!!day && day >= range.from && day <= range.to);

/**
 * Case-insensitive partial match on bill no, customer / retailer, mobile and any
 * of the bill's credit-note numbers. A phone-like query ("98745 63212",
 * "98745-632") also matches the mobile on its digits alone.
 */
export function matchesSalesReturnSearch(
  term: string,
  f: { billNo?: string; customer?: string; mobile?: string; creditNotes: (string | undefined)[] },
): boolean {
  const q = term.trim().toLowerCase();
  if (!q) return true;
  if ([f.billNo, f.customer, f.mobile, ...f.creditNotes].some(v => (v || '').toLowerCase().includes(q))) return true;
  if (/^[\d\s+\-()]+$/.test(q)) {
    const digits = q.replace(/\D/g, '');
    return digits.length > 0 && (f.mobile || '').replace(/\D/g, '').includes(digits);
  }
  return false;
}
