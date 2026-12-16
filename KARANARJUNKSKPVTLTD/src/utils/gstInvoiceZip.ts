/**
 * GST Report → "Export PDFs (ZIP)".
 *
 * One PDF per bill in the selection, in the same layout as that bill's own
 * Print / Reprint button (caExport.billToPdf, the renderer Worklist → Invoices
 * and Order History already use), plus the register file(s) the caller adds.
 * Nothing is written to Firestore. The PDF and ZIP code loads only when an
 * export is run.
 */
import type { InvoiceTemplateBranding } from '../types/invoiceTemplate';
import { safeFileName } from './billFilters';
import { salesInvoiceIso, salesInvoiceNo } from './billFigures';
import { registerBillKind, type RegisterOrder, type RegisterSource } from './gstr1';
import { isLiveSalesOrder, salesReportDate } from './salesReport';
import type { ZipEntry } from './zipStore';

/** A salesOrders document with its id, as the bill PDF renderers take it. */
export type ZipBill = RegisterOrder & Record<string, unknown> & { id: string };

export type ZipBranding = Partial<InvoiceTemplateBranding> | null;

/** Files for the top of the archive, built from the bills whose PDF was created. */
export type ZipRegisterBuilder = (bills: ZipBill[], branding: ZipBranding) => Promise<ZipEntry[]> | ZipEntry[];

export const B2B_FOLDER = 'B2B Invoices';
export const B2C_FOLDER = 'B2C Bills';

const withId = (o: RegisterSource<RegisterOrder>): ZipBill => ({ ...(o.data as Record<string, unknown>), id: o.id }) as ZipBill;

/** True for a B2B invoice (printed in the B2B invoice layout); false for a counter (POS) bill. */
export const isB2BZipBill = (b: ZipBill): boolean => registerBillKind(b) === 'b2b_invoice';

/**
 * Live tax bills dated in the period, oldest first. Sales orders, khata
 * entries and portal orders have no invoice print and are left out — the same
 * rule the B2B / B2C Small tabs use.
 */
export function taxBillsInPeriod(orders: RegisterSource<RegisterOrder>[], from: string, to: string): ZipBill[] {
    const bills: ZipBill[] = [];
    for (const o of orders) {
        if (!isLiveSalesOrder(o.data) || !registerBillKind(o.data)) continue;
        const date = salesReportDate(o.data);
        if (!date || date < from || date > to) continue;
        bills.push(withId(o));
    }
    return sortZipBills(bills);
}

/** The given bills, by id, oldest first. Ids that are no longer in the list are skipped. */
export function zipBillsById(orders: RegisterSource<RegisterOrder>[], ids: Iterable<string>): ZipBill[] {
    const wanted = new Set(ids);
    return sortZipBills(orders.filter(o => wanted.has(o.id)).map(withId));
}

/** Oldest first, then by bill number (KA-2 before KA-10). */
export function sortZipBills(bills: ZipBill[]): ZipBill[] {
    return [...bills].sort((a, b) =>
        (salesInvoiceIso(a) ?? '').localeCompare(salesInvoiceIso(b) ?? '')
        || salesInvoiceNo(a).localeCompare(salesInvoiceNo(b), undefined, { numeric: true }));
}

/** 'B2B Invoices/B2B-0001 - Kisan Agro.pdf' */
export function zipEntryName(b: ZipBill): string {
    const b2b = isB2BZipBill(b);
    const party = String(b.retailerName ?? '').trim() || (b2b ? 'Unknown' : 'Walk-in Customer');
    return `${b2b ? B2B_FOLDER : B2C_FOLDER}/${safeFileName(`${salesInvoiceNo(b)} - ${party}`)}.pdf`;
}

export interface GstZipOptions {
    bills: ZipBill[];
    branding: ZipBranding;
    /** ZIP file name without the extension. */
    fileBase: string;
    registers?: ZipRegisterBuilder;
    onProgress?: (done: number, total: number) => void;
}

export interface GstZipResult { fileName: string; count: number; failed: string[] }

/** Builds the ZIP and starts the download. A bill whose PDF fails is skipped and reported. */
export async function exportGstBillsZip(opts: GstZipOptions): Promise<GstZipResult> {
    const [{ billToPdf }, { buildZip, downloadBytes }] = await Promise.all([import('./caExport'), import('./zipStore')]);
    const entries: ZipEntry[] = [];
    const ok: ZipBill[] = [];
    const failed: string[] = [];

    for (let i = 0; i < opts.bills.length; i++) {
        const bill = opts.bills[i];
        try {
            const data = await billToPdf(isB2BZipBill(bill) ? 'sales' : 'pos', bill, opts.branding);
            entries.push({ name: zipEntryName(bill), data });
            ok.push(bill);
        } catch (error) {
            console.error(`PDF failed for ${salesInvoiceNo(bill)}`, error);
            failed.push(salesInvoiceNo(bill));
        }
        opts.onProgress?.(i + 1, opts.bills.length);
    }

    const registers = opts.registers ? await opts.registers(ok, opts.branding) : [];
    const fileName = `${safeFileName(opts.fileBase).replace(/\s+/g, '_')}.zip`;
    downloadBytes(buildZip([...registers, ...entries]), fileName);
    return { fileName, count: ok.length, failed };
}
