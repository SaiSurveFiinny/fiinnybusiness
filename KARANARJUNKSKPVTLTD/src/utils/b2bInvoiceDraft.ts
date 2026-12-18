/**
 * B2B invoice drafts — shared shape and pure helpers (no Firestore, no React).
 *
 * A draft is an unfinished B2B GST invoice form saved for a retailer. It lives
 * OUTSIDE salesOrders, at
 *
 *   tenants/{tenantId}/retailers/{retailerId}/invoiceDrafts/{draftId}
 *   (master tenant: retailers/{retailerId}/invoiceDrafts/{draftId})
 *
 * so it is never read by sales, outstanding, payment, stock, GST or report
 * code, all of which read salesOrders / payments. The retailer subcollection is
 * already covered by the deployed rules (retailers/{rId}/{subcollection=**}):
 * admin/analyst read and write; that retailer's portal user may read.
 *
 * Numbering: a draft gets its own reference (DRAFT-0007) from
 * counters/b2bDraftCounter. It never touches counters/b2bInvoiceCounter: the
 * official invoice number is still assigned only when the draft is saved as a
 * real invoice through the normal Save / Save & Print workflow, which then
 * deletes the draft.
 */

export const INVOICE_DRAFTS_SUBCOLLECTION = 'invoiceDrafts';
export const DRAFT_COUNTER_ID = 'b2bDraftCounter';

/**
 * Roles the Firestore rules let write a retailer subcollection (isAdminOrAnalyst:
 * admin, analyst, legacy master). Other roles never see draft controls, so they
 * never hit a permission error.
 */
export const canManageInvoiceDrafts = (role: string | null | undefined): boolean =>
    ['admin', 'analyst', 'master'].includes(String(role || ''));

export const formatDraftNumber = (seq: number): string => `DRAFT-${String(seq).padStart(4, '0')}`;

/** One saved line: the invoice form's row, as entered (strings, like the form). */
export interface InvoiceDraftRow {
    productId: string;
    itemDescription: string;
    mfgCompany: string;
    sku: string;
    hsnCode: string;
    batchNo: string;
    expDate: string;
    gstPct: string;
    per: string;
    quantity: string;
    rate: string;
    grossAmount: number;
    packing?: string;
    mrp?: string;
    boxes?: string;
    boxQty?: string;
    midOff?: string;
    discountPct?: string;
}

/** The invoice form header as entered. The invoice number is deliberately absent. */
export interface InvoiceDraftHeader {
    invoiceDate: string;
    termsOfDelivery: string;
    modeOfPayment: string;
    salesmanName: string;
    salesmanId: string;
    buyerName: string;
    buyerAddress: string;
    buyerGstin: string;
    buyerContact: string;
    buyerState: string;
    retailerId: string;
    transporterId: string;
    transporterName: string;
    transporterContact: string;
}

export interface InvoiceDraft {
    id: string;
    draftNumber: string;
    revision?: number;
    discountAmount?: number;
    retailerId: string;
    retailerName: string;
    header: InvoiceDraftHeader;
    rows: InvoiceDraftRow[];
    billFormat?: 'A5' | 'A4';
    /** Display only (Drafts tab). Recomputed by the invoice form on open; never used for money. */
    itemCount: number;
    netAmount: number;
    createdAt?: { toDate?: () => Date; seconds?: number };
    updatedAt?: { toDate?: () => Date; seconds?: number };
    createdBy?: { uid: string; name: string };
    updatedBy?: { uid: string; name: string };
}

/** Firestore rejects `undefined`; drop such keys from a plain object. */
export function withoutUndefined<T extends object>(o: T): T {
    return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** "Urea 45kg, DAP 50kg +2 more" — for the Drafts tab. */
export function draftItemsSummary(rows: InvoiceDraftRow[], show = 2): string {
    const names = rows.map(r => (r.itemDescription || '').trim()).filter(Boolean);
    if (names.length === 0) return '—';
    const head = names.slice(0, show).join(', ');
    return names.length > show ? `${head} +${names.length - show} more` : head;
}

/** Firestore timestamp (or its plain shape) → Date. */
export function draftTimestamp(ts: InvoiceDraft['updatedAt']): Date | null {
    if (ts?.toDate) return ts.toDate();
    if (ts?.seconds) return new Date(ts.seconds * 1000);
    return null;
}
