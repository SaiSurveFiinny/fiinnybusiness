import { describe, expect, it } from 'vitest';
import {
    buildB2BRegister, buildB2csRegister, buildRegisterDocs, productGstRate, registerBillKind,
    resolveRegisterPeriod, reviewDocs, stateLabel, zeroRateProductIds,
    type RegisterInput, type RegisterOrder, type RegisterReturn, type RegisterSource,
} from './gstr1';

const SELLER = '27AABCU9603R1ZM';      // Maharashtra
const BUYER_MH = '27AAPFU0939F1ZV';    // Maharashtra
const BUYER_KA = '29AAPFU0939F1ZV';    // Karnataka

const order = (id: string, data: RegisterOrder): RegisterSource<RegisterOrder> => ({ id, data });
const ret = (id: string, data: RegisterReturn): RegisterSource<RegisterReturn> => ({ id, data });

const build = (over: Partial<RegisterInput>) =>
    buildRegisterDocs({ orders: [], returns: [], sellerGstin: SELLER, from: '2026-12-01', to: '2026-12-31', ...over });

/** A B2B GST invoice: line grossAmount is GST-inclusive, totals saved as B2BInvoicePage saves them. */
const b2bInvoice = (over: RegisterOrder = {}): RegisterOrder => ({
    orderNumber: 'B2B-0001', invoiceType: 'B2B_GST', invoiceDate: '2026-12-05', retailerName: 'Baliraja Agro',
    buyerGstin: BUYER_MH,
    lineItems: [{ itemDescription: 'Urea', gstPct: 5, quantity: 10, rate: 105, grossAmount: 1050 }],
    taxableValue: 1000, cgst: 25, sgst: 25, totalTax: 50, netAmount: 1050, grandTotal: 1050,
    ...over,
});

/** A POS bill: line amount is GST-inclusive; no totals are saved. */
const posBill = (over: RegisterOrder = {}): RegisterOrder => ({
    orderNumber: 'KA-0001', invoiceDate: '2026-12-06', retailerName: 'Ramesh Patil',
    lineItems: [{ productId: 'p1', productName: 'Pesticide', gstPct: 18, quantity: 1, mrp: 118, amount: 118 }],
    grandTotal: 118,
    ...over,
});

describe('registerBillKind', () => {
    it('keeps invoices and POS bills, and drops entries that are not tax bills', () => {
        expect(registerBillKind({ invoiceType: 'B2B_GST', orderNumber: 'B2B-0001' })).toBe('b2b_invoice');
        expect(registerBillKind({ orderNumber: 'KA-0042' })).toBe('pos_bill');
        expect(registerBillKind({ orderNumber: 'SO-2026-0007' })).toBeNull();        // sales order
        expect(registerBillKind({ source: 'khata', grandTotal: 500 })).toBeNull();   // Digital Khata manual entry
        expect(registerBillKind({ orderNumber: 'ORD-123456', type: 'b2b_self_serve' })).toBeNull(); // retailer-portal order
    });
});

describe('B2B register', () => {
    it('lists an invoice to a registered buyer with its place of supply and CGST/SGST', () => {
        const { docs } = build({ orders: [order('a', b2bInvoice())] });
        const reg = buildB2BRegister(docs, 'gst');
        expect(reg.invoices).toHaveLength(1);
        expect(reg.invoices[0]).toMatchObject({
            number: 'B2B-0001', date: '2026-12-05', party: 'Baliraja Agro', gstin: BUYER_MH, registered: true,
            placeOfSupply: '27-Maharashtra', interState: false, value: 1050, taxClass: 'gst',
            rows: [{ rate: 5, taxable: 1000, cgst: 25, sgst: 25, igst: 0 }],
        });
        expect(reg.invoiceTotals).toMatchObject({ count: 1, value: 1050, taxable: 1000, cgst: 25, sgst: 25, igst: 0, totalTax: 50 });
    });

    it('charges IGST when the buyer is in another state, though the invoice saved CGST + SGST', () => {
        const { docs } = build({ orders: [order('a', b2bInvoice({ buyerGstin: BUYER_KA }))] });
        expect(docs[0]).toMatchObject({
            placeOfSupply: '29-Karnataka', interState: true, cgst: 0, sgst: 0, igst: 50, totalTax: 50,
            rows: [{ rate: 5, taxable: 1000, cgst: 0, sgst: 0, igst: 50 }],
        });
    });

    it('gives one row per GST rate and adds up to the totals printed on the invoice', () => {
        const { docs } = build({
            orders: [order('a', b2bInvoice({
                lineItems: [
                    { itemDescription: 'A', gstPct: 5, grossAmount: 333.33 },
                    { itemDescription: 'B', gstPct: 5, grossAmount: 333.33 },
                    { itemDescription: 'C', gstPct: 18, grossAmount: 777.77 },
                ],
                // Saved by the invoice screen: sums rounded once, a paisa off the per-rate rows.
                taxableValue: 1294.05, cgst: 75.19, sgst: 75.19, totalTax: 150.38, netAmount: 1444, grandTotal: 1444,
            }))],
        });
        const [doc] = docs;
        expect(doc.rows.map(r => r.rate)).toEqual([5, 18]);
        expect(doc.taxable).toBe(1294.05);
        expect(doc.totalTax).toBe(150.38);
        expect(doc.value).toBe(1444);
    });

    it('does not bend the rows to saved totals that are far off', () => {
        const { docs } = build({ orders: [order('a', b2bInvoice({ taxableValue: 5000, totalTax: 900 }))] });
        expect(docs[0]).toMatchObject({ taxable: 1000, totalTax: 50 });
    });

    it('falls back to the saved totals when an old invoice has no lines', () => {
        const { docs } = build({ orders: [order('a', b2bInvoice({ lineItems: [], taxableValue: 2000, cgst: 180, sgst: 180, totalTax: 360 }))] });
        expect(docs[0].rows).toEqual([{ rate: 18, taxable: 2000, cgst: 180, sgst: 180, igst: 0 }]);
        expect(docs[0].taxClass).toBe('gst');
    });

    it('treats a mistyped GSTIN as a registered buyer but "NA" as none', () => {
        const { docs } = build({
            orders: [
                order('typo', b2bInvoice({ orderNumber: 'B2B-0002', buyerGstin: '27AAPFU0939F1Z' })), // 14 characters
                order('na', b2bInvoice({ orderNumber: 'B2B-0003', buyerGstin: 'NA' })),
            ],
        });
        const typo = docs.find(d => d.id === 'typo')!, na = docs.find(d => d.id === 'na')!;
        expect(typo).toMatchObject({ registered: true, gstinStatus: 'invalid' });
        expect(na).toMatchObject({ registered: false, gstin: '', placeOfSupply: '27-Maharashtra' });
        expect(buildB2BRegister(docs, 'all').invoices.map(d => d.id)).toEqual(['typo']);
        expect(buildB2csRegister(docs, 'all').bills.map(d => d.id)).toEqual(['na']);
    });

    it('deducts credit notes issued to registered buyers', () => {
        const { docs } = build({
            orders: [order('a', b2bInvoice())],
            returns: [ret('cn', {
                returnNumber: 'B2B-CN-0001', returnDate: '2026-12-10', channel: 'b2b', status: 'completed',
                originalOrderId: 'a', originalOrderNumber: 'B2B-0001', originalInvoiceDate: '2026-12-05',
                customerName: 'Baliraja Agro', buyerGstin: BUYER_MH, reason: 'Defective / Damaged',
                lineItems: [{ productName: 'Urea', gstPct: 5, returnQty: 2, amount: 210 }],
                taxableReturn: 200, totalTaxReturn: 10, returnTotal: 210,
            })],
        });
        const reg = buildB2BRegister(docs, 'gst');
        expect(reg.creditNotes).toHaveLength(1);
        expect(reg.creditNotes[0]).toMatchObject({
            kind: 'credit_note', number: 'B2B-CN-0001', originalNumber: 'B2B-0001', originalDate: '2026-12-05',
            value: 210, taxable: 200, totalTax: 10, taxClass: 'gst',
        });
        expect(reg.netTotals).toMatchObject({ count: 1, value: 840, taxable: 800, cgst: 20, sgst: 20, totalTax: 40 });
    });

    it('searches by invoice number, buyer or GSTIN', () => {
        const { docs } = build({
            orders: [
                order('a', b2bInvoice()),
                order('b', b2bInvoice({ orderNumber: 'B2B-0002', retailerName: 'Kisan Seva Kendra', buyerGstin: BUYER_KA })),
            ],
        });
        expect(buildB2BRegister(docs, 'all', 'kisan').invoices.map(d => d.id)).toEqual(['b']);
        expect(buildB2BRegister(docs, 'all', '0001').invoices.map(d => d.id)).toEqual(['a']);
        expect(buildB2BRegister(docs, 'all', '29aapfu').invoices.map(d => d.id)).toEqual(['b']);
    });
});

describe('B2C Small register', () => {
    it('sums bills without a GSTIN by place of supply and rate', () => {
        const { docs } = build({
            orders: [
                order('p1', posBill()),
                order('p2', posBill({ orderNumber: 'KA-0002', lineItems: [{ productId: 'p1', gstPct: 18, amount: 236 }, { productId: 'p2', gstPct: 5, amount: 105 }], grandTotal: 341 })),
            ],
        });
        const reg = buildB2csRegister(docs, 'gst');
        expect(reg.bills).toHaveLength(2);
        expect(reg.summary).toEqual([
            { stateCode: '27', placeOfSupply: '27-Maharashtra', rate: 5, billCount: 1, grossTaxable: 100, creditTaxable: 0, taxable: 100, cgst: 2.5, sgst: 2.5, igst: 0, totalTax: 5 },
            { stateCode: '27', placeOfSupply: '27-Maharashtra', rate: 18, billCount: 2, grossTaxable: 300, creditTaxable: 0, taxable: 300, cgst: 27, sgst: 27, igst: 0, totalTax: 54 },
        ]);
        expect(reg.netTotals).toMatchObject({ count: 2, value: 459, taxable: 400, totalTax: 59 });
    });

    it('nets a credit note against the rate it was billed at', () => {
        const { docs } = build({
            orders: [order('p1', posBill({ lineItems: [{ productId: 'p1', gstPct: 18, amount: 236 }], grandTotal: 236 }))],
            returns: [ret('cn', {
                returnNumber: 'CN-0001', returnDate: '2026-12-08', channel: 'b2c', status: 'completed', originalOrderId: 'p1',
                originalOrderNumber: 'KA-0001', customerName: 'Ramesh Patil',
                lineItems: [{ productId: 'p1', gstPct: 18, returnQty: 1, amount: 118 }], taxableReturn: 100, totalTaxReturn: 18, returnTotal: 118,
            })],
        });
        const reg = buildB2csRegister(docs, 'gst');
        expect(reg.summary).toEqual([
            { stateCode: '27', placeOfSupply: '27-Maharashtra', rate: 18, billCount: 1, grossTaxable: 200, creditTaxable: 100, taxable: 100, cgst: 9, sgst: 9, igst: 0, totalTax: 18 },
        ]);
        expect(reg.creditNotes[0]).toMatchObject({ originalNumber: 'KA-0001', originalDate: '2026-12-06', taxClass: 'gst' });
        expect(reg.netTotals).toMatchObject({ value: 118, taxable: 100, totalTax: 18 });
    });

    it('leaves the place of supply blank when the seller has no GSTIN', () => {
        const { docs } = build({ sellerGstin: '', orders: [order('p1', posBill())] });
        expect(docs[0]).toMatchObject({ stateCode: '', placeOfSupply: '', interState: false });
    });
});

describe('GST, Non-GST and needs review', () => {
    const zeroRated = posBill({ lineItems: [{ productId: 'seed', productName: 'Seeds', gstPct: 0, amount: 500 }], grandTotal: 500 });

    it('calls a bill with no tax Non-GST when its product really is 0%', () => {
        const { docs } = build({ orders: [order('p', zeroRated)], productRates: new Map([['seed', 0]]) });
        expect(docs[0]).toMatchObject({ taxClass: 'non_gst', reviewLines: [], taxable: 500, totalTax: 0 });
        expect(buildB2csRegister(docs, 'non_gst').bills).toHaveLength(1);
        expect(buildB2csRegister(docs, 'gst').bills).toHaveLength(0);
    });

    it('puts a 0% POS bill under review when the product has no GST % set', () => {
        const { docs } = build({ orders: [order('p', zeroRated)], productRates: new Map([['seed', null]]) });
        expect(docs[0]).toMatchObject({ taxClass: 'review', reviewReason: 'zero_rate_unconfirmed' });
        expect(docs[0].reviewLines).toEqual([{ productId: 'seed', name: 'Seeds', amount: 500, issue: 'rate_not_set', productRate: null }]);
        expect(buildB2csRegister(docs, 'gst').bills).toHaveLength(0);
        expect(buildB2csRegister(docs, 'non_gst').bills).toHaveLength(0);
        expect(buildB2csRegister(docs, 'all').bills).toHaveLength(1);
        expect(reviewDocs(docs, false)).toHaveLength(1);
    });

    it('flags a 0% line whose product now carries a rate, but keeps a taxed bill under GST', () => {
        const mixed = posBill({
            lineItems: [{ productId: 'p1', productName: 'Pesticide', gstPct: 18, amount: 118 }, { productId: 'x', productName: 'Sprayer', gstPct: 0, amount: 200 }],
            grandTotal: 318,
        });
        const { docs } = build({ orders: [order('p', mixed)], productRates: new Map([['x', 12]]) });
        expect(docs[0].taxClass).toBe('gst');
        expect(docs[0].reviewLines).toEqual([{ productId: 'x', name: 'Sprayer', amount: 200, issue: 'rate_differs', productRate: 12 }]);
        expect(reviewDocs(docs, false)).toHaveLength(1);
    });

    it('skips the 0% check when product rates were not supplied, and for B2B invoices', () => {
        expect(build({ orders: [order('p', zeroRated)] }).docs[0].taxClass).toBe('non_gst');
        const invoice = b2bInvoice({ lineItems: [{ productId: 'seed', itemDescription: 'Seeds', gstPct: 0, grossAmount: 500 }], taxableValue: 500, cgst: 0, sgst: 0, totalTax: 0, netAmount: 500, grandTotal: 500 });
        const { docs } = build({ orders: [order('a', invoice)], productRates: new Map([['seed', null]]) });
        expect(docs[0]).toMatchObject({ taxClass: 'non_gst', reviewLines: [] });
    });

    it('puts a bill with only a total under review: nothing says how much is tax', () => {
        const { docs } = build({ orders: [order('p', { orderNumber: 'KA-0009', invoiceDate: '2026-12-02', grandTotal: 900 })] });
        expect(docs[0]).toMatchObject({ taxClass: 'review', reviewReason: 'no_tax_details', value: 900, totalTax: 0 });
    });

    it('lets a mode saved on the bill win', () => {
        const { docs } = build({
            orders: [
                order('a', posBill({ taxMode: 'non_gst' })),
                order('b', { ...zeroRated, orderNumber: 'KA-0002', taxMode: 'gst' }),
            ],
            productRates: new Map([['seed', null]]),
        });
        expect(docs.find(d => d.id === 'a')!.taxClass).toBe('non_gst');
        expect(docs.find(d => d.id === 'b')).toMatchObject({ taxClass: 'gst', reviewLines: [] });
    });

    it('puts a credit note on the same side as the bill it corrects, even when that bill is older than the period', () => {
        const { docs } = build({
            orders: [order('old', posBill({ invoiceDate: '2026-11-20', lineItems: [{ productId: 'p1', gstPct: 18, amount: 118 }, { productId: 'seed', gstPct: 0, amount: 500 }], grandTotal: 618 }))],
            returns: [ret('cn', { returnNumber: 'CN-0002', returnDate: '2026-12-03', status: 'completed', originalOrderId: 'old', lineItems: [{ productId: 'seed', gstPct: 0, returnQty: 1, amount: 500 }], returnTotal: 500 })],
            productRates: new Map([['seed', 0]]),
        });
        expect(docs).toHaveLength(1);
        expect(docs[0]).toMatchObject({ kind: 'credit_note', taxClass: 'gst', totalTax: 0, value: 500, originalNumber: 'KA-0001' });
    });
});

describe('what goes into the period', () => {
    it('leaves out cancelled and deleted bills, other dates and entries that are not bills', () => {
        const result = build({
            orders: [
                order('ok', posBill()),
                order('cancelled', posBill({ orderNumber: 'KA-0002', status: 'cancelled' })),
                order('deleted', posBill({ orderNumber: 'KA-0003', deleted: true })),
                order('november', posBill({ orderNumber: 'KA-0004', invoiceDate: '2026-11-30' })),
                order('so', { orderNumber: 'SO-2026-0001', invoiceDate: '2026-12-04', grandTotal: 1000 }),
                order('khata', { source: 'khata', invoiceDate: '2026-12-04', grandTotal: 300 }),
            ],
            returns: [ret('void', { returnNumber: 'CN-0009', returnDate: '2026-12-09', status: 'cancelled', returnTotal: 50 })],
        });
        expect(result.docs.map(d => d.id)).toEqual(['ok']);
        expect(result.notBills).toBe(2);
    });

    it('orders documents by date, then by number', () => {
        const { docs } = build({
            orders: [
                order('c', posBill({ orderNumber: 'KA-0010', invoiceDate: '2026-12-02' })),
                order('b', posBill({ orderNumber: 'KA-0009', invoiceDate: '2026-12-02' })),
                order('a', posBill({ orderNumber: 'KA-0020', invoiceDate: '2026-12-01' })),
            ],
        });
        expect(docs.map(d => d.id)).toEqual(['a', 'b', 'c']);
    });

    it('lists only the products that sit on 0% lines of POS bills in the period', () => {
        const ids = zeroRateProductIds([
            order('a', posBill({ lineItems: [{ productId: 'p1', gstPct: 18, amount: 118 }, { productId: 'seed', gstPct: 0, amount: 500 }] })),
            order('b', posBill({ invoiceDate: '2026-11-01', lineItems: [{ productId: 'old', gstPct: 0, amount: 10 }] })),
            order('c', b2bInvoice({ lineItems: [{ productId: 'b2b', gstPct: 0, grossAmount: 10 }] })),
            order('d', posBill({ taxMode: 'non_gst', lineItems: [{ productId: 'explicit', gstPct: 0, amount: 10 }] })),
        ], '2026-12-01', '2026-12-31');
        expect(ids).toEqual(['seed']);
    });
});

describe('helpers', () => {
    it('reads a product GST % and tells "not set" from 0', () => {
        expect(productGstRate(0)).toBe(0);
        expect(productGstRate('12')).toBe(12);
        expect(productGstRate(undefined)).toBeNull();
        expect(productGstRate('')).toBeNull();
        expect(productGstRate('abc')).toBeNull();
    });

    it('formats a place of supply the GSTR-1 way', () => {
        expect(stateLabel('27')).toBe('27-Maharashtra');
        expect(stateLabel('99')).toBe('');
        expect(stateLabel('')).toBe('');
    });
});

describe('resolveRegisterPeriod', () => {
    it('covers the whole calendar month', () => {
        expect(resolveRegisterPeriod('month', 2026, 11)).toMatchObject({ from: '2026-12-01', to: '2026-12-31', label: 'December 2026', slug: '2026-12' });
        expect(resolveRegisterPeriod('month', 2028, 1)).toMatchObject({ from: '2028-02-01', to: '2028-02-29' }); // leap year
    });

    it('covers the financial year the month falls in', () => {
        expect(resolveRegisterPeriod('fy', 2026, 11)).toMatchObject({ from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27', slug: 'FY2026-27' });
        expect(resolveRegisterPeriod('fy', 2027, 1)).toMatchObject({ from: '2026-04-01', to: '2027-03-31', label: 'FY 2026-27' }); // February belongs to the FY that began last April
        expect(resolveRegisterPeriod('fy', 2027, 3)).toMatchObject({ from: '2027-04-01', to: '2028-03-31', label: 'FY 2027-28' });
    });

    it('takes a typed range, swaps reversed ends and leaves a blank end open', () => {
        expect(resolveRegisterPeriod('range', 2026, 11, '2026-12-15', '2026-12-01')).toMatchObject({ from: '2026-12-01', to: '2026-12-15', slug: '2026-12-01_to_2026-12-15' });
        expect(resolveRegisterPeriod('range', 2026, 11, '2026-12-10', '')).toMatchObject({ from: '2026-12-10', to: '9999-12-31' });
        expect(resolveRegisterPeriod('range', 2026, 11)).toMatchObject({ from: '0000-01-01', to: '9999-12-31', label: 'All dates', slug: 'all' });
    });
});
