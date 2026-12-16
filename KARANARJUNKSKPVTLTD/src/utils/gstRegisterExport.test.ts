import { describe, expect, it } from 'vitest';
import en from '../locales/en/translation.json';
import hi from '../locales/hi/translation.json';
import mr from '../locales/mr/translation.json';
import { buildB2BRegister, buildB2csRegister, buildRegisterDocs } from './gstr1';
import {
    b2bTables, b2csTables, buildRegisterCsv, buildRegisterPrintHtml, buildRegisterWorkbook,
    type RegisterExportMeta, type RegisterTable,
} from './gstRegisterExport';

const SELLER = '27AABCU9603R1ZM';
const meta: RegisterExportMeta = {
    title: 'B2B Register', businessName: 'Agri <Inputs> & Co', gstin: SELLER,
    periodLabel: 'December 2026', typeLabel: 'GST', fileBase: 'gst-b2b-gst-2026-12',
};

const { docs } = buildRegisterDocs({
    sellerGstin: SELLER, from: '2026-12-01', to: '2026-12-31',
    orders: [
        { id: 'inv', data: {
            orderNumber: 'B2B-0001', invoiceType: 'B2B_GST', invoiceDate: '2026-12-05', retailerName: 'बळीराजा कृषी केंद्र', buyerGstin: '27AAPFU0939F1ZV',
            lineItems: [{ itemDescription: 'Urea', gstPct: 5, grossAmount: 1050 }, { itemDescription: 'Pesticide', gstPct: 18, grossAmount: 1180 }],
            taxableValue: 2000, cgst: 115, sgst: 115, totalTax: 230, netAmount: 2230, grandTotal: 2230,
        } },
        { id: 'pos', data: { orderNumber: 'KA-0001', invoiceDate: '2026-12-06', lineItems: [{ productId: 'p1', gstPct: 18, amount: 236 }], grandTotal: 236 } },
    ],
    returns: [
        { id: 'cn1', data: { returnNumber: 'B2B-CN-0001', returnDate: '2026-12-10', channel: 'b2b', status: 'completed', originalOrderId: 'inv', originalOrderNumber: 'B2B-0001', lineItems: [{ gstPct: 5, amount: 105 }], returnTotal: 105 } },
        { id: 'cn2', data: { returnNumber: 'CN-0001', returnDate: '2026-12-11', channel: 'b2c', status: 'completed', originalOrderId: 'pos', originalOrderNumber: 'KA-0001', lineItems: [{ gstPct: 18, amount: 118 }], returnTotal: 118 } },
    ],
});
const b2b = b2bTables(buildB2BRegister(docs, 'all'));
const b2cs = b2csTables(buildB2csRegister(docs, 'all'));

const expectAligned = (table: RegisterTable) => {
    const width = table.head.length;
    expect(table.weights).toHaveLength(width);
    expect(table.foot).toHaveLength(width);
    for (const row of table.body) expect(row).toHaveLength(width);
    for (const col of [...table.amountColumns, ...table.dateColumns]) expect(col).toBeLessThan(width);
    // Every amount column holds numbers; every date column an ISO day (or nothing).
    for (const row of table.body) {
        for (const col of table.amountColumns) expect(typeof row[col]).toBe('number');
        for (const col of table.dateColumns) expect(String(row[col])).toMatch(/^(\d{4}-\d{2}-\d{2})?$/);
    }
};

describe('register tables', () => {
    it('keeps every row, the totals row and the widths aligned with the headings', () => {
        expect(b2b.map(t => t.name)).toEqual(['B2B Invoices', 'B2B Credit Notes']);
        expect(b2cs.map(t => t.name)).toEqual(['B2C Small Summary', 'B2C Small Bills', 'B2C Small Credit Notes']);
        [...b2b, ...b2cs].forEach(expectAligned);
    });

    it('writes one row per GST rate and repeats the invoice value on each, as the GSTR-1 template does', () => {
        const [invoices] = b2b;
        expect(invoices.body).toEqual([
            ['27AAPFU0939F1ZV', 'बळीराजा कृषी केंद्र', 'B2B-0001', '2026-12-05', 2230, '27-Maharashtra', 5, 1000, 25, 25, 0, 50, 'GST'],
            ['27AAPFU0939F1ZV', 'बळीराजा कृषी केंद्र', 'B2B-0001', '2026-12-05', 2230, '27-Maharashtra', 18, 1000, 90, 90, 0, 180, 'GST'],
        ]);
        // The totals row counts the invoice once.
        expect(invoices.foot).toEqual(['', 'TOTAL (1 invoices)', '', '', 2230, '', '', 2000, 115, 115, 0, 230, '']);
    });

    it('shows the B2C Small summary net of credit notes', () => {
        const [summary, bills] = b2cs;
        expect(summary.body).toEqual([['27-Maharashtra', 18, 1, 200, 100, 100, 9, 9, 0, 18]]);
        expect(summary.foot).toEqual(['TOTAL', '', 1, 200, 100, 100, 9, 9, 0, 18]);
        expect(bills.body[0].slice(0, 4)).toEqual(['KA-0001', '2026-12-06', 'Walk-in Customer', 236]);
    });

    it('leaves the credit-note sheets out when there are none', () => {
        const only = buildRegisterDocs({ sellerGstin: SELLER, from: '2026-12-01', to: '2026-12-31', orders: [], returns: [] }).docs;
        expect(b2bTables(buildB2BRegister(only, 'gst')).map(t => t.name)).toEqual(['B2B Invoices']);
        expect(b2csTables(buildB2csRegister(only, 'gst')).map(t => t.name)).toEqual(['B2C Small Summary', 'B2C Small Bills']);
    });
});

describe('register writers', () => {
    it('writes a CSV with the heading lines, dates and two-decimal amounts', async () => {
        const csv = await buildRegisterCsv(b2b, meta);
        const lines = csv.split(/\r?\n/);
        expect(lines[0]).toBe('B2B Register');
        expect(lines[2]).toBe('December 2026  ·  GST');
        expect(csv).toContain('GSTIN of Recipient,Receiver Name,Invoice Number,Invoice Date,Invoice Value');
        expect(csv).toContain('27AAPFU0939F1ZV,बळीराजा कृषी केंद्र,B2B-0001,05 Dec 2026,2230.00,27-Maharashtra,5,1000.00,25.00,25.00,0.00,50.00,GST');
    });

    it('writes one worksheet per table', async () => {
        const book = await buildRegisterWorkbook(b2cs, meta);
        expect(book.SheetNames).toEqual(['B2C Small Summary', 'B2C Small Bills', 'B2C Small Credit Notes']);
    });

    it('escapes names in the print page', () => {
        const html = buildRegisterPrintHtml(b2b, meta);
        expect(html).toContain('Agri &lt;Inputs&gt; &amp; Co');
        expect(html).not.toContain('<Inputs>');
        expect(html).toContain('<h2>B2B Invoices</h2>');
    });
});

describe('translations', () => {
    it('has the same register keys in English, Hindi and Marathi', () => {
        const keys = (bundle: { gst_reports: Record<string, unknown> }) => Object.keys(bundle.gst_reports.reg as Record<string, string>).sort();
        expect(keys(hi)).toEqual(keys(en));
        expect(keys(mr)).toEqual(keys(en));
        for (const bundle of [en, hi, mr]) {
            expect(bundle.gst_reports.tab_b2b).toBeTruthy();
            expect(bundle.gst_reports.tab_b2cs).toBeTruthy();
        }
    });
});
