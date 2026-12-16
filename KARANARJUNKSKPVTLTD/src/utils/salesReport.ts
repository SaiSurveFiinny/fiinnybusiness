/**
 * Sales Report — pure calculation helpers.
 *
 * Extracted from SalesReportPage so the field-mapping logic (which must agree
 * with how POS / B2B invoices actually store their sales orders) can be
 * unit-tested in isolation. No Firestore, no React here.
 *
 * IMPORTANT: this module only READS the existing salesOrders schema written by
 * POSPage (B2C) and B2BInvoicePage (B2B). It never introduces a new sales
 * model, and it must not diverge from the payment fields those pages persist:
 *   - grandTotal / netAmount / totalAmount — the bill total
 *   - amountPaid / paidAmount              — how much has been collected
 *   - creditAmount                         — POS-recorded outstanding (B2C)
 *   - paymentStatus                        — 'Paid' | 'Partial' | 'Pending'
 */

import { erpRecordDate } from './dateRanges';
import { type SaleChannel } from './stockReport';

export type { SaleChannel };

// Payment classification surfaced in the report — derived from paid vs. total,
// NOT from the raw paymentMethod string (which can be UPI/Card/Khata/etc.).
export type PaymentType = 'cash' | 'credit' | 'partial' | 'returned';

export const PAYMENT_TYPE_LABEL: Record<PaymentType, string> = {
    cash:    'Paid',
    returned: 'Returned',
    credit:  'Pending',
    partial: 'Partial',
};

// ── Raw shape (a subset of the salesOrders document) ────────────────────────
export interface RawSalesOrder {
    orderNumber?: string;
    invoiceDate?: string;
    invoiceType?: string;
    createdAt?: unknown;
    status?: string;
    deleted?: boolean;

    // Customer / party (POS uses retailerName+address; B2B uses buyerName+buyerAddress).
    retailerName?: string;
    buyerName?: string;
    address?: string;
    buyerAddress?: string;
    taluka?: string;
    district?: string;
    pin?: string | number;

    // Amounts — several aliases exist across POS/B2B; resolve in priority order.
    grandTotal?: number | string;
    netAmount?: number | string;
    totalAmount?: number | string;
    amount?: number | string;
    amountPaid?: number | string;
    paidAmount?: number | string;
    creditAmount?: number | string;
    paymentStatus?: string;
    paymentMethod?: string;
    modeOfPayment?: string;
    // Additive sum of all completed return amounts against this bill.
    returnTotal?: number;
}

export interface SalesBillRow {
    orderId: string;
    billNumber: string;
    date: string;                // YYYY-MM-DD (invoiceDate)
    channel: SaleChannel;        // sale_pos (B2C) | sale_b2b
    customerName: string;
    address: string;
    billAmount: number; // immutable invoice value
    netSales: number;
    appliedPaid: number; // excludes excess payments credited or refunded
    amountPaid: number;
    outstanding: number;         // credit / outstanding remaining on the bill
    paymentType: PaymentType;
    paymentMode?: string;
}

const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};

const has = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

/** The bill total — first defined alias among the POS/B2B aliases. */
export function resolveBillAmount(o: RawSalesOrder): number {
    return num(o.grandTotal ?? o.netAmount ?? o.totalAmount ?? o.amount ?? 0);
}

/**
 * How much has been collected against the bill. Mirrors POSPage's live
 * outstanding lookup: prefer the explicit amountPaid/paidAmount field; when
 * absent, fall back to the paymentStatus flag (Paid ⇒ fully paid, else 0).
 */
export function resolveAmountPaid(o: RawSalesOrder, billAmount: number): number {
    const raw = has(o.amountPaid) ? o.amountPaid : o.paidAmount;
    if (has(raw)) return Math.max(0, num(raw));
    if (String(o.paymentStatus || o.status || '').trim().toLowerCase() === 'paid') return billAmount;
    const credit = num(o.creditAmount);
    return credit > 0 ? Math.max(0, billAmount - credit) : 0;
}

export const isLiveSalesOrder = (order: { status?: string; deleted?: boolean }): boolean =>
    order.deleted !== true && !['cancelled', 'canceled', 'draft', 'void', 'voided', 'rejected', 'deleted']
        .includes(String(order.status ?? '').trim().toLowerCase());

export function salesReportDate(order: RawSalesOrder): string | null {
    return erpRecordDate(order.invoiceDate) ?? erpRecordDate(order.createdAt);
}

export function salesReportChannel(order: RawSalesOrder): SaleChannel {
    if (order.invoiceType === 'B2B_GST') return 'sale_b2b';
    const number = String(order.orderNumber ?? '').trim();
    return /^(SO-|B2B[-/]|[A-Z][A-Z0-9]*\/\d{2}-\d{2}\/\d+$)/i.test(number) ? 'sale_b2b' : 'sale_pos';
}

export function resolveOnlineAmount(order: RawSalesOrder & { finalTotal?: unknown }): number {
    return salesAmountAfterReturns(order, num(order.amount ?? order.grandTotal ?? order.finalTotal));
}

export function salesAmountAfterReturns(order: RawSalesOrder, gross = resolveBillAmount(order)): number {
    // Both POS and B2B post cumulative credit notes on the original bill.
    // Net against its invoice date once. Do not also subtract the returns collection.
    if (['returned', 'refunded', 'fully_returned', 'fully_refunded'].includes(String(order.status).trim().toLowerCase())) return 0;
    return Math.max(0, Math.round(gross * 100) - Math.max(0, Math.round(num(order.returnTotal) * 100))) / 100;
}

// Returned quantities use the original line index, before filtering products.
// Legacy credits without quantities reduce value only, since quantities are unknown.
export function netSaleLine(bill: Pick<SalesBillRow, 'netSales' | 'billAmount'>,
    returnedQty: Record<string, number> | undefined, index: number, quantity: number, value: number) {
    const qty = Math.max(0, quantity - Math.max(0, num(returnedQty?.[index])));
    if (!qty || !bill.netSales) return { qty, amount: 0 };
    const fraction = returnedQty && Object.keys(returnedQty).length
        ? qty / quantity : bill.netSales / bill.billAmount;
    return { qty, amount: Math.round(value * fraction * 100) / 100 };
}

export function resolveBillOutstanding(netBill: number, paid: number): number {
    return Math.max(0, Math.round(netBill * 100) - Math.round(paid * 100)) / 100;
}

/**
 * Payment classification for the report. Derived purely from paid vs. total so
 * paid + outstanding always reconciles to the bill:
 *   - nothing outstanding  → Cash (fully settled)
 *   - nothing paid         → Credit
 *   - some of each         → Partial
 */
export function classifyPayment(billAmount: number, amountPaid: number): PaymentType {
    if (resolveBillOutstanding(billAmount, amountPaid) === 0) return 'cash';
    if (amountPaid <= 0.005) return 'credit';
    return 'partial';
}

/** Compose a human-readable address across the differing POS/B2B fields. */
export function resolveAddress(o: RawSalesOrder): string {
    if (has(o.buyerAddress)) return String(o.buyerAddress).trim();
    return [o.address, o.taluka, o.district, o.pin]
        .map(p => (has(p) ? String(p).trim() : ''))
        .filter(Boolean)
        .join(', ');
}

/**
 * Map one salesOrders document to a report row. Returns null for cancelled
 * or deleted orders, and documents with no valid business date.
 */
export function resolveSalesBill(orderId: string, o: RawSalesOrder): SalesBillRow | null {
    if (!isLiveSalesOrder(o)) return null;
    const date = salesReportDate(o);
    if (!date) return null;

    const billNumber = String(o.orderNumber ?? '').trim() || orderId.slice(-8).toUpperCase();
    const channel = salesReportChannel(o);
    const billAmount = resolveBillAmount(o);
    const amountPaid = Math.min(Math.max(0, billAmount), resolveAmountPaid(o, billAmount));
    const netBill = salesAmountAfterReturns(o, billAmount);
    const outstanding = resolveBillOutstanding(netBill, amountPaid);
    const paymentType = netBill === 0 && billAmount > 0 ? 'returned' : classifyPayment(netBill, amountPaid);

    return {
        orderId,
        billNumber,
        date,
        channel,
        customerName: o.retailerName || o.buyerName || 'Walk-in Customer',
        address: resolveAddress(o),
        billAmount,
        netSales: netBill,
        appliedPaid: Math.min(netBill, Math.round(amountPaid * 100) / 100),
        amountPaid,
        outstanding,
        paymentType,
        paymentMode: o.paymentMethod || o.modeOfPayment,
    };
}
