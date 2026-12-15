/**
 * Retailer-level B2B financials — pure helpers shared by the Partner Worklist and
 * the retailer detail page (summary cards, Partner Analytics, Overview and the
 * Outstanding Statement). No Firestore, no React here.
 *
 *   Total Sales  = sum of live salesOrders (not deleted, not cancelled),
 *                  net of B2B Sales Returns (credit notes) against them
 *   Total Paid   = sum of every entry in retailers/{id}/payments
 *   Outstanding  = max(0, Total Sales − Total Paid)
 *
 * Order-wise dues come from each order's own amountPaid, which the payment and
 * allocation flows already keep up to date. Retailer payments are never
 * subtracted from an individual order a second time.
 */
import { isLiveSalesOrder, salesAmountAfterReturns, resolveAmountPaid, resolveBillAmount, type RawSalesOrder } from './salesReport';

export type RetailerSalesOrder = RawSalesOrder & {
    id: string;
    invoiceNumber?: string;
    invoiceType?: string;
    returnTotal?: number;
    deleted?: boolean;
    createdAt?: { toDate?: () => Date; seconds?: number };
};

/** Amounts below half a paisa are floating-point noise, not a due. */
const EPSILON = 0.005;
const round2 = (n: number) => Math.round(n * 100) / 100;

export { isLiveSalesOrder };

/** The invoice total as billed. `amount` is deliberately not an alias here: salesOrders never use it. */
export const salesOrderGrossTotal = (so: RawSalesOrder): number =>
    resolveBillAmount({ ...so, amount: 0 }) || 0;

/**
 * Value of the Sales Returns (credit notes) booked against a B2B GST invoice:
 * the additive `returnTotal` linkage the B2B return flow writes on the original
 * invoice. Always 0 for POS bills and plain Sales Orders: their returns are
 * handled by the POS / Khata screens, which this module must not change.
 */
export const b2bReturnedAmount = (so: { invoiceType?: string; returnTotal?: number | string }): number =>
    so.invoiceType === 'B2B_GST' ? Math.max(0, Number(so.returnTotal) || 0) : 0;

/**
 * What the retailer owes for an order: the billed total less any B2B Sales
 * Returns against it. The original invoice total is never changed in Firestore;
 * the return is netted here, the same way POS / Khata net B2C returns.
 */
export const salesOrderTotal = (so: RawSalesOrder & { invoiceType?: string; returnTotal?: number | string }): number =>
    salesAmountAfterReturns({ status: so.status, returnTotal: b2bReturnedAmount(so) }, salesOrderGrossTotal(so));

export function computeRetailerFinancials<T extends RetailerSalesOrder>(
    salesOrders: T[],
    payments: { amount?: number | string }[],
) {
    const liveOrders = salesOrders.filter(isLiveSalesOrder);
    const totalSales = round2(liveOrders.reduce((s, so) => s + salesOrderTotal(so), 0));
    const totalPaid = round2(payments.reduce((s, p) => s + (Number(p.amount) || 0), 0));
    return {
        liveOrders,
        totalSales,
        totalPaid,
        outstanding: Math.max(0, round2(totalSales - totalPaid)),
        averageOrderValue: liveOrders.length > 0 ? Math.round(totalSales / liveOrders.length) : 0,
    };
}

/** The business date of an order: invoiceDate, falling back to createdAt. */
export function salesOrderDate(so: RetailerSalesOrder): Date | null {
    if (so.invoiceDate) {
        const d = new Date(so.invoiceDate);
        if (!Number.isNaN(d.getTime())) return d;
    }
    if (so.createdAt?.toDate) return so.createdAt.toDate();
    if (so.createdAt?.seconds) return new Date(so.createdAt.seconds * 1000);
    return null;
}

export const formatOrderDate = (d: Date | null): string =>
    d ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export function latestOrderDate(orders: RetailerSalesOrder[]): Date | null {
    return orders.reduce<Date | null>((latest, so) => {
        const d = salesOrderDate(so);
        return d && (!latest || d > latest) ? d : latest;
    }, null);
}

export interface UnpaidOrderRow {
    id: string;
    orderNumber: string;
    date: Date | null;
    total: number;
    paid: number;
    outstanding: number;
    status: 'Pending' | 'Partial';
}

export interface OutstandingStatement {
    /** Live orders with money still due, oldest first. */
    rows: UnpaidOrderRow[];
    /** Sum of the rows' outstanding amounts. */
    orderOutstanding: number;
    /** Total Sales − Total Paid, the figure shown on the summary cards. */
    accountOutstanding: number;
    /**
     * orderOutstanding − accountOutstanding (kept for compatibility). It mixes
     * every account-level item below and is clamped by accountOutstanding, so
     * the statement shows the breakdown instead.
     */
    difference: number;

    // ── Account reconciliation: orderOutstanding − returnCredit − overpaidCredit
    //    − unappliedPayments + otherAdjustment = accountBalance ──
    /**
     * Paid beyond the net value (after B2B Sales Returns) on returned invoices:
     * the credit the returns left on the account. Returns never change
     * amountPaid or the payment entries, so this is never part of unappliedPayments.
     */
    returnCredit: number;
    /** The invoices that carry returnCredit. */
    returnCreditRows: { id: string; orderNumber: string; amount: number }[];
    /** Paid beyond the order value on orders, not caused by a return. */
    overpaidCredit: number;
    /**
     * Total Paid (payment entries) − Σ amountPaid on live orders.
     * > 0: payments received that no order's amountPaid reflects (e.g. unallocated).
     * < 0: orders show more paid than the payment entries add up to.
     */
    unappliedPayments: number;
    /** Rounding left over so the lines add up exactly (normally 0). */
    otherAdjustment: number;
    /** Total Sales − Total Paid, signed. Negative means the retailer is in credit. */
    accountBalance: number;
    /** max(0, −accountBalance): credit held on the retailer's account (not a refund). */
    creditBalance: number;
}

export function buildOutstandingStatement(
    salesOrders: RetailerSalesOrder[],
    payments: { amount?: number | string }[],
): OutstandingStatement {
    const { liveOrders, totalSales, totalPaid, outstanding: accountOutstanding } = computeRetailerFinancials(salesOrders, payments);

    // Per order: paid beyond what the order is worth, split into the part a
    // B2B Sales Return created (at most the returned value) and any other
    // overpayment. Same total / paid figures as the rows below.
    let ordersPaid = 0;
    let returnCredit = 0;
    let overpaidCredit = 0;
    const returnCreditRows: OutstandingStatement['returnCreditRows'] = [];
    for (const so of liveOrders) {
        const total = salesOrderTotal(so);
        const paid = resolveAmountPaid(so, total);
        ordersPaid += paid;
        const excess = Math.max(0, paid - total);
        if (excess <= EPSILON) continue;
        const fromReturn = Math.min(excess, b2bReturnedAmount(so));
        if (fromReturn > EPSILON) {
            returnCredit += fromReturn;
            returnCreditRows.push({ id: so.id, orderNumber: so.orderNumber || so.invoiceNumber || so.id.slice(-8).toUpperCase(), amount: round2(fromReturn) });
        }
        overpaidCredit += excess - fromReturn;
    }

    const rows = liveOrders
        .map((so): UnpaidOrderRow => {
            const total = salesOrderTotal(so);
            const paid = resolveAmountPaid(so, total);
            return {
                id: so.id,
                orderNumber: so.orderNumber || so.invoiceNumber || so.id.slice(-8).toUpperCase(),
                date: salesOrderDate(so),
                total,
                paid,
                outstanding: Math.max(0, round2(total - paid)),
                status: paid > EPSILON ? 'Partial' : 'Pending',
            };
        })
        .filter(r => r.outstanding > EPSILON)
        .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) || a.orderNumber.localeCompare(b.orderNumber));

    const orderOutstanding = round2(rows.reduce((s, r) => s + r.outstanding, 0));
    const difference = round2(orderOutstanding - accountOutstanding);
    const nz = (n: number) => (Math.abs(n) > EPSILON ? round2(n) : 0);

    const accountBalance = round2(totalSales - totalPaid);
    const unappliedPayments = nz(totalPaid - ordersPaid);
    returnCredit = nz(returnCredit);
    overpaidCredit = nz(overpaidCredit);
    const otherAdjustment = nz(accountBalance - (orderOutstanding - returnCredit - overpaidCredit - unappliedPayments));

    return {
        rows,
        orderOutstanding,
        accountOutstanding,
        difference: nz(difference),
        returnCredit,
        returnCreditRows,
        overpaidCredit,
        unappliedPayments,
        otherAdjustment,
        accountBalance,
        creditBalance: nz(Math.max(0, -accountBalance)),
    };
}
