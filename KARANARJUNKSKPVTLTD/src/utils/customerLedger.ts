import { salesOrderTotal } from './retailerFinancials';
import { isLiveSalesOrder, resolveAmountPaid, resolveBillAmount, resolveBillOutstanding,
    salesAmountAfterReturns, salesReportChannel, salesReportDate, type RawSalesOrder } from './salesReport';

type Identity = { name?: string; number?: string };
export type Customer = Identity & {
    id: string; createdAt?: unknown; totalSales?: number; totalPaid?: number; outstandingAmount?: number; channel?: string; previousContacts?: Identity[];
    atPost?: string; district?: string; taluka?: string; pin?: string;
};
type Order = RawSalesOrder & {
    id: string; retailerId?: string; customerName?: string; customerPhone?: string; phoneNumber?: string;
    lineItems?: unknown[]; paymentDate?: string; paymentNotes?: string;
};

export function billBalance(o: RawSalesOrder) {
    const gross = resolveBillAmount(o);
    const total = salesAmountAfterReturns(o, gross);
    const paid = Math.min(total, resolveAmountPaid(o, gross));
    const outstanding = resolveBillOutstanding(total, paid);
    const paymentStatus = !outstanding ? 'Paid' : paid > 0.005 ? 'Partial' : 'Pending';
    return { total, paid, outstanding, paymentStatus };
}

const phone = (v: unknown) => String(v ?? '').replace(/\D/g, '').slice(-10);
const name = (v: unknown) => String(v ?? '').trim().toLowerCase();

// A linked bill belongs only to its recorded account. For older POS bills,
// never assign a shared phone or name to multiple customers.
export function customerResolver(customers: Customer[]) {
    const byId = new Map(customers.map(c => [c.id, c]));
    const phones = new Map<string, Customer | null>();
    const names = new Map<string, Customer | null>();
    function index(map: typeof phones, key: string, c: Customer) {
        if (key) map.set(key, map.has(key) && map.get(key) !== c ? null : c);
    }
    for (const c of customers) {
        if (c.channel !== 'pos') continue;
        for (const contact of [c, ...(c.previousContacts ?? [])]) {
            index(phones, phone(contact.number), c);
            index(names, name(contact.name), c);
        }
    }
    return (o: Omit<Order, 'id'>) => {
        const linked = String(o.retailerId ?? '').trim();
        const b2b = salesReportChannel(o) === 'sale_b2b';
        if (linked) {
            const c = byId.get(linked);
            return b2b && c?.channel === 'pos' ? undefined : c;
        }
        if (b2b) return;
        const key = phone(o.customerPhone || o.phoneNumber);
        if (key && phones.has(key)) return phones.get(key) ?? undefined;
        const c = names.get(name(o.customerName || o.retailerName));
        if (!c || (key && phone(c.number))) return;
        return c;
    };
}

export function customerBooks(customers: Customer[], orders: Order[]) {
    const resolve = customerResolver(customers);
    function entry(o: Order, pos: boolean) {
        const balance = billBalance(o);
        return { ...o, invoiceDate: salesReportDate(o) ?? '', paymentMethod: o.paymentMethod || o.modeOfPayment,
            grandTotal: pos ? balance.total : salesOrderTotal(o), ...balance };
    }
    const books = new Map(customers.map(c => [c.id, {
        orders: [] as ReturnType<typeof entry>[], totalSales: 0, outstanding: 0, totalPaid: 0, lastOrder: '',
    }]));
    let unassignedDue = 0;
    const unassigned: ReturnType<typeof entry>[] = [];
    for (const o of orders) {
        if (!isLiveSalesOrder(o)) continue;
        const c = resolve(o);
        if (!c) {
            if (salesReportChannel(o) === 'sale_pos') {
                const { outstanding } = billBalance(o);
                if (outstanding > 0) {
                    unassignedDue += outstanding;
                    unassigned.push(entry(o, true));
                }
            }
            continue;
        }
        const book = books.get(c.id)!;
        const row = entry(o, c.channel === 'pos');
        book.orders.push(row);
        book.totalSales += row.grandTotal;
        book.totalPaid += row.paid;
        book.outstanding += row.outstanding;
        if (row.invoiceDate > book.lastOrder) book.lastOrder = row.invoiceDate;
    }
    return { books, unassignedDue, unassigned };
}
