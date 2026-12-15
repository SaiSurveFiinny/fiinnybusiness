import { resolveBillAmount, salesReportChannel, type RawSalesOrder } from './salesReport';
import { gstFromInclusive } from './stockReport';

type TaxOrder = RawSalesOrder & {
    taxableValue?: number; cgst?: number; sgst?: number; igst?: number; totalTax?: number;
    lineItems?: { amount?: number; gstPct?: number }[];
};

// Prefer the invoice's posted totals. Counter invoices store GST-inclusive
// lines, with discounts and transport applied separately to the bill total.
export function gstInvoiceFigures(order: TaxOrder) {
    const numeric = (v: unknown) => Number.isFinite(Number(v)) ? Number(v) : 0;
    const present = (v: unknown) => v != null && v !== '' && Number.isFinite(Number(v));
    let taxableValue = numeric(order.taxableValue);
    let cgst = numeric(order.cgst), sgst = numeric(order.sgst);
    const igst = numeric(order.igst);
    const posted = [order.taxableValue, order.cgst, order.sgst, order.igst, order.totalTax].some(present);
    const lines = Array.isArray(order.lineItems) ? order.lineItems : [];
    const rates = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
    if (!posted && salesReportChannel(order) === 'sale_pos' && lines.length &&
        lines.every(l => present(l?.amount) && present(l?.gstPct) && Number(l.gstPct) >= 0)) {
        for (const line of lines) {
            const amount = numeric(line.amount), rate = numeric(line.gstPct);
            const tax = gstFromInclusive(amount, rate);
            const group = rates.get(rate) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
            group.taxable += amount - tax;
            group.cgst += tax / 2;
            group.sgst += tax / 2;
            rates.set(rate, group);
            taxableValue += amount - tax;
            cgst += tax / 2;
            sgst += tax / 2;
        }
    }
    const totalTax = present(order.totalTax) ? numeric(order.totalTax) : cgst + sgst + igst;
    const netAmount = [order.grandTotal, order.netAmount, order.totalAmount, order.amount].some(present)
        ? resolveBillAmount(order) : taxableValue + totalTax;
    return { taxableValue, cgst, sgst, igst, totalTax, netAmount, rates, missingTax: !posted && !rates.size };
}
