import { billBalance } from './customerLedger';
import { isLiveSalesOrder, salesReportChannel, type RawSalesOrder } from './salesReport';
import { salesOrderTotal } from './retailerFinancials';

type AccountOrder = RawSalesOrder & { retailerId?: string };
const paise = (amount: number) => Math.round(amount * 100);

// Account credit stays with its owner. Unlinked invoices cannot be assigned
// to a partner by name, nor can they consume another partner's credit.
export function receivables(orders: AccountOrder[], payments: ReadonlyMap<string, number>) {
    const sales = new Map<string, number>();
    let pos = 0, unlinked = 0, partner = 0, credit = 0;
    let linkedSales = 0, unlinkedSales = 0;
    const unlinkedBills: string[] = [];
    for (const order of orders) {
        if (!isLiveSalesOrder(order)) continue;
        if (salesReportChannel(order) === 'sale_pos') {
            pos += paise(billBalance(order).outstanding);
            continue;
        }
        const id = order.retailerId;
        if (!id || !payments.has(id)) {
            const { total, outstanding } = billBalance(order);
            unlinked += paise(outstanding);
            unlinkedSales += paise(total);
            if (outstanding > 0 && order.orderNumber) unlinkedBills.push(order.orderNumber);
            continue;
        }
        const value = paise(salesOrderTotal(order));
        linkedSales += value;
        sales.set(id, (sales.get(id) ?? 0) + value);
    }
    for (const [id, paid] of payments) {
        const balance = (sales.get(id) ?? 0) - paise(paid);
        partner += Math.max(0, balance);
        credit += Math.max(0, -balance);
    }
    return {
        partnerDue: partner / 100, posDue: pos / 100, unlinkedDue: unlinked / 100,
        linkedSales: linkedSales / 100, unlinkedSales: unlinkedSales / 100,
        partnerCredit: credit / 100, unlinkedBills: unlinkedBills.sort(),
        retailerOutstanding: (partner + pos + unlinked) / 100,
    };
}
