/**
 * GST B2B and B2C Small registers, in the GSTR-1 layout (tables 4 and 7), built
 * from the bills the ERP already stores. Pure — no Firestore, no React.
 *
 * It only READS what the billing screens write:
 *   salesOrders   B2B GST invoices (B2BInvoicePage) and POS bills (POSPage).
 *                 Line amounts are GST-inclusive: `grossAmount` on B2B lines,
 *                 `amount` on POS lines, each with its `gstPct`.
 *   returns       credit notes (ReturnsPage, b2bSalesReturnService). Line
 *                 `amount` is GST-inclusive, with its `gstPct`.
 *
 * Four things the stored data does not say, and how they are settled here:
 *   • What is a bill. salesOrders also holds sales orders ('SO-'), Digital
 *     Khata manual entries and retailer-portal orders ('ORD-'). None of those
 *     is a tax bill, so they are left out (and counted, so the page can say so).
 *   • Inter-state. Invoices save CGST + SGST even for an out-of-state buyer, so
 *     IGST is worked out from the state codes of the two GSTINs.
 *   • Place of supply. The state of the buyer's GSTIN; for a buyer without a
 *     GSTIN, the seller's own state (bills carry no state field).
 *   • GST vs Non-GST. See utils/taxMode.ts. A POS line saved at 0% is trusted
 *     only when the product itself is 0%: POS prints 5% for a product with no
 *     GST % set but saves 0%, so such a bill is put under "needs review"
 *     instead of being counted as Non-GST.
 */
import { GST_RATES, reverseCalcGST, round2 } from './gstCalculator';
import { INDIAN_STATES } from './gstinValidator';
import { formatIsoDate, gstinStatus, normalizeGstin, toIsoDate, type GstinStatus } from './billFilters';
import { num } from './billFigures';
import { erpRecordDate } from './dateRanges';
import {
    isLiveSalesOrder, resolveBillAmount, salesReportChannel, salesReportDate,
    type RawSalesOrder, type SaleChannel,
} from './salesReport';
import { explicitTaxMode, type TaxMode, type TaxModeFilter } from './taxMode';

// ── Shapes ──────────────────────────────────────────────────────────────────

/** A salesOrders document, as far as the registers read it. */
export interface RegisterOrder extends RawSalesOrder {
    buyerGstin?: unknown;
    source?: unknown;
    type?: unknown;
    taxMode?: unknown;
    taxableValue?: unknown;
    cgst?: unknown;
    sgst?: unknown;
    igst?: unknown;
    totalTax?: unknown;
    lineItems?: unknown;
}

/** A returns document (credit note), as far as the registers read it. */
export interface RegisterReturn {
    returnNumber?: unknown;
    returnDate?: unknown;
    createdAt?: unknown;
    status?: string;
    deleted?: boolean;
    channel?: unknown;
    originalOrderId?: unknown;
    originalOrderNumber?: unknown;
    originalInvoiceDate?: unknown;
    customerName?: unknown;
    buyerGstin?: unknown;
    reason?: unknown;
    taxMode?: unknown;
    lineItems?: unknown;
    taxableReturn?: unknown;
    totalTaxReturn?: unknown;
    returnTotal?: unknown;
}

export interface RegisterSource<T> { id: string; data: T }

/** GST, Non-GST, or not yet decidable from the saved data. */
export type RegisterClass = TaxMode | 'review';
export type ReviewReason = 'no_tax_details' | 'zero_rate_unconfirmed';
export type ZeroRateIssue = 'rate_not_set' | 'rate_differs';
export type BillKind = 'b2b_invoice' | 'pos_bill';

export interface RateRow { rate: number; taxable: number; cgst: number; sgst: number; igst: number }

/** A line billed at 0% whose product does not say 0%. */
export interface ReviewLine {
    productId: string;
    name: string;
    amount: number;
    issue: ZeroRateIssue;
    /** The product's current GST %, or null when it has none. */
    productRate: number | null;
}

/** One invoice or credit note, ready for either register. */
export interface RegisterDoc {
    kind: 'invoice' | 'credit_note';
    id: string;
    number: string;
    /** 'YYYY-MM-DD' */
    date: string;
    party: string;
    /** Normalised GSTIN of a registered buyer; '' otherwise. */
    gstin: string;
    gstinStatus: GstinStatus;
    /** True when the buyer gave a GSTIN (even a mistyped one). */
    registered: boolean;
    stateCode: string;
    /** '27-Maharashtra'; '' when no state is known. */
    placeOfSupply: string;
    interState: boolean;
    channel: SaleChannel;
    /** Invoice value / credit note value. */
    value: number;
    rows: RateRow[];
    taxable: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
    taxClass: RegisterClass;
    reviewReason?: ReviewReason;
    reviewLines: ReviewLine[];
    // Credit notes only.
    originalId?: string;
    originalNumber?: string;
    originalDate?: string;
    reason?: string;
}

export interface RegisterInput {
    /** Every salesOrders document: a credit note's original bill may predate the period. */
    orders: RegisterSource<RegisterOrder>[];
    returns: RegisterSource<RegisterReturn>[];
    sellerGstin?: string;
    /** Inclusive 'YYYY-MM-DD' bounds. */
    from: string;
    to: string;
    /** productId → the product's GST % (null = none set / product not found). Omit to skip the 0% check. */
    productRates?: ReadonlyMap<string, number | null>;
}

export interface RegisterResult {
    docs: RegisterDoc[];
    /** Live salesOrders entries in the period that are not tax bills. */
    notBills: number;
}

export interface RegisterTotals {
    count: number;
    value: number;
    taxable: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
}

export interface B2BRegister {
    invoices: RegisterDoc[];
    creditNotes: RegisterDoc[];
    invoiceTotals: RegisterTotals;
    creditTotals: RegisterTotals;
    /** Invoices less credit notes; `count` is the number of invoices. */
    netTotals: RegisterTotals;
}

export interface B2csSummaryRow {
    stateCode: string;
    placeOfSupply: string;
    rate: number;
    billCount: number;
    grossTaxable: number;
    creditTaxable: number;
    /** grossTaxable − creditTaxable */
    taxable: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
}

export interface B2csRegister {
    summary: B2csSummaryRow[];
    bills: RegisterDoc[];
    creditNotes: RegisterDoc[];
    billTotals: RegisterTotals;
    creditTotals: RegisterTotals;
    /** Bills less credit notes; `count` is the number of bills. */
    netTotals: RegisterTotals;
}

// ── Small helpers ───────────────────────────────────────────────────────────

const has = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

/** Rounding difference between an invoice's saved totals and its per-rate rows that is safe to absorb. */
const ROUNDING_SLACK = 0.05;
const TAX_EPSILON = 0.005;

const stateCodeOf = (gstin: string): string => {
    const code = gstin.slice(0, 2);
    return INDIAN_STATES[code] ? code : '';
};

/** '27' → '27-Maharashtra' (the GSTR-1 place-of-supply format); '' when unknown. */
export const stateLabel = (code: string): string =>
    code && INDIAN_STATES[code] ? `${code}-${INDIAN_STATES[code]}` : '';

/** A product's GST % as a number, or null when the product has none set. */
export function productGstRate(value: unknown): number | null {
    if (!has(value)) return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Which kind of tax bill a salesOrders document is; null when it is not a bill at all. */
export function registerBillKind(o: RegisterOrder): BillKind | null {
    if (o.invoiceType === 'B2B_GST') return 'b2b_invoice';
    const number = text(o.orderNumber).toUpperCase();
    if (o.source === 'khata' || o.type === 'b2b_self_serve' || number.startsWith('SO-') || number.startsWith('ORD-')) return null;
    return salesReportChannel(o) === 'sale_b2b' ? 'b2b_invoice' : 'pos_bill';
}

// ── Buyer: registered or not, and where the supply lands ────────────────────

function buyerTax(rawGstin: unknown, sellerGstin: string) {
    const typed = normalizeGstin(rawGstin);
    const status = gstinStatus(typed);
    // A 13–16 character entry is a mistyped GSTIN — still a registered buyer, to
    // be corrected before filing. "NA", a dash or a phone number is not.
    const registered = status === 'valid' || (status === 'invalid' && typed.length >= 13 && typed.length <= 16);
    const sellerState = stateCodeOf(sellerGstin);
    const buyerState = registered ? stateCodeOf(typed) : '';
    const stateCode = buyerState || sellerState;
    return {
        gstin: registered ? typed : '',
        gstinStatus: status,
        registered,
        stateCode,
        placeOfSupply: stateLabel(stateCode),
        interState: !!buyerState && !!sellerState && buyerState !== sellerState,
    };
}

// ── Lines → per-rate rows ───────────────────────────────────────────────────

interface Line { productId: string; name: string; rate: number; amount: number }

/** Reads B2B lines (grossAmount), POS lines (amount) and credit-note lines (amount) alike. */
function readLines(raw: unknown): Line[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry): Line[] => {
        if (!entry || typeof entry !== 'object') return [];
        const li = entry as Record<string, unknown>;
        const qty = num(li.returnQty ?? li.quantity);
        const amount = num(li.grossAmount ?? li.amount ?? li.total) || round2(qty * num(li.rate ?? li.mrp ?? li.price));
        if (!(amount > 0)) return [];
        return [{
            productId: text(li.productId),
            name: text(li.itemDescription ?? li.productName ?? li.description) || 'Item',
            rate: Math.max(0, num(li.gstPct ?? li.gstRate)),
            amount,
        }];
    });
}

function makeRow(rate: number, taxable: number, tax: number, interState: boolean): RateRow {
    const t = round2(tax);
    if (interState) return { rate, taxable: round2(taxable), cgst: 0, sgst: 0, igst: t };
    const cgst = round2(t / 2);
    return { rate, taxable: round2(taxable), cgst, sgst: round2(t - cgst), igst: 0 };
}

function rowsFromLines(lines: Line[], interState: boolean): RateRow[] {
    const byRate = new Map<number, { taxable: number; tax: number }>();
    for (const l of lines) {
        const { taxableValue, taxAmount } = reverseCalcGST(l.amount, l.rate);
        const group = byRate.get(l.rate) ?? { taxable: 0, tax: 0 };
        group.taxable += taxableValue;
        group.tax += taxAmount;
        byRate.set(l.rate, group);
    }
    return [...byRate.entries()]
        .sort(([a], [b]) => a - b)
        .map(([rate, g]) => makeRow(rate, g.taxable, g.tax, interState));
}

interface StoredTotals { taxable?: number; tax?: number }

const rowTax = (r: RateRow) => r.cgst + r.sgst + r.igst;

/**
 * Per-rate rows are each rounded to the paisa, so their sum can sit a paisa or
 * two off the totals printed on the invoice. That difference — and only a
 * difference that small — is absorbed by the largest row, so the register adds
 * up to the invoice.
 */
function settleRounding(rows: RateRow[], stored: StoredTotals, interState: boolean): void {
    if (stored.taxable !== undefined) {
        const diff = round2(round2(stored.taxable) - rows.reduce((s, r) => s + r.taxable, 0));
        if (diff !== 0 && Math.abs(diff) <= ROUNDING_SLACK) {
            const big = rows.reduce((a, b) => (b.taxable > a.taxable ? b : a));
            big.taxable = round2(big.taxable + diff);
        }
    }
    const taxed = rows.filter(r => r.rate > 0);
    if (stored.tax !== undefined && taxed.length) {
        const diff = round2(round2(stored.tax) - rows.reduce((s, r) => s + rowTax(r), 0));
        if (diff !== 0 && Math.abs(diff) <= ROUNDING_SLACK) {
            const big = taxed.reduce((a, b) => (b.taxable > a.taxable ? b : a));
            if (interState) {
                big.igst = round2(big.igst + diff);
            } else {
                const tax = round2(big.cgst + big.sgst + diff);
                big.cgst = round2(tax / 2);
                big.sgst = round2(tax - big.cgst);
            }
        }
    }
}

/** 4.99 → 5: a rate worked back from saved totals lands a hair off the slab. */
function snapRate(rate: number): number {
    const slab = GST_RATES.find(r => Math.abs(r - rate) < 0.06);
    return slab ?? round2(rate);
}

function resolveRows(lines: Line[], stored: StoredTotals | null, interState: boolean, value: number) {
    if (lines.length) {
        const rows = rowsFromLines(lines, interState);
        if (stored) settleRounding(rows, stored, interState);
        return { rows, noTaxDetails: false };
    }
    if (stored) {
        const taxable = stored.taxable ?? 0, tax = stored.tax ?? 0;
        const rate = taxable > 0 ? snapRate(tax / taxable * 100) : 0;
        return { rows: [makeRow(rate, taxable, tax, interState)], noTaxDetails: false };
    }
    // Only a total was saved: nothing says how much of it is tax.
    return { rows: [makeRow(0, value, 0, false)], noTaxDetails: true };
}

function sumRows(rows: RateRow[]) {
    const sum = (k: keyof RateRow) => round2(rows.reduce((s, r) => s + r[k], 0));
    const cgst = sum('cgst'), sgst = sum('sgst'), igst = sum('igst');
    return { taxable: sum('taxable'), cgst, sgst, igst, totalTax: round2(cgst + sgst + igst) };
}

// ── The 0% check (POS bills only) ───────────────────────────────────────────

function zeroRateIssues(lines: Line[], productRates: ReadonlyMap<string, number | null>): ReviewLine[] {
    return lines.flatMap((l): ReviewLine[] => {
        if (l.rate !== 0) return [];
        const productRate = productRates.get(l.productId) ?? null;
        if (productRate === 0) return [];
        return [{
            productId: l.productId, name: l.name, amount: round2(l.amount),
            issue: productRate === null ? 'rate_not_set' : 'rate_differs', productRate,
        }];
    });
}

// ── One document ────────────────────────────────────────────────────────────

interface Context { sellerGstin: string; productRates?: ReadonlyMap<string, number | null> }

function invoiceDoc(id: string, o: RegisterOrder, kind: BillKind, date: string, ctx: Context): RegisterDoc {
    const buyer = buyerTax(o.buyerGstin, ctx.sellerGstin);
    const lines = readLines(o.lineItems);
    const savedTotals = [o.taxableValue, o.cgst, o.sgst, o.igst, o.totalTax].some(has);
    const savedIgst = num(o.igst);
    const stored: StoredTotals | null = savedTotals ? {
        taxable: has(o.taxableValue) ? num(o.taxableValue) : undefined,
        tax: has(o.totalTax) ? num(o.totalTax)
            : [o.cgst, o.sgst, o.igst].some(has) ? num(o.cgst) + num(o.sgst) + savedIgst : undefined,
    } : null;
    const interState = buyer.interState || savedIgst > TAX_EPSILON;
    const billAmount = resolveBillAmount(o);
    const { rows, noTaxDetails } = resolveRows(lines, stored, interState, billAmount);
    const sums = sumRows(rows);

    const explicit = explicitTaxMode(o);
    const reviewLines = kind === 'pos_bill' && !explicit && ctx.productRates ? zeroRateIssues(lines, ctx.productRates) : [];
    let taxClass: RegisterClass;
    let reviewReason: ReviewReason | undefined;
    if (explicit) taxClass = explicit;
    else if (noTaxDetails) { taxClass = 'review'; reviewReason = 'no_tax_details'; }
    else if (sums.totalTax > TAX_EPSILON) taxClass = 'gst';
    else if (reviewLines.length) { taxClass = 'review'; reviewReason = 'zero_rate_unconfirmed'; }
    else taxClass = 'non_gst';

    return {
        kind: 'invoice',
        id,
        number: text(o.orderNumber) || id.slice(-8).toUpperCase(),
        date,
        party: text(o.retailerName) || text(o.buyerName),
        ...buyer,
        interState,
        channel: kind === 'b2b_invoice' ? 'sale_b2b' : 'sale_pos',
        value: billAmount || round2(sums.taxable + sums.totalTax),
        rows,
        ...sums,
        taxClass,
        reviewReason,
        reviewLines,
    };
}

function creditNoteDoc(
    id: string, r: RegisterReturn, date: string, ctx: Context,
    original: RegisterDoc | undefined, originalOrder: RegisterOrder | undefined,
): RegisterDoc {
    const buyer = buyerTax(has(r.buyerGstin) ? r.buyerGstin : originalOrder?.buyerGstin, ctx.sellerGstin);
    const lines = readLines(r.lineItems);
    const stored: StoredTotals | null = [r.taxableReturn, r.totalTaxReturn].some(has) ? {
        taxable: has(r.taxableReturn) ? num(r.taxableReturn) : undefined,
        tax: has(r.totalTaxReturn) ? num(r.totalTaxReturn) : undefined,
    } : null;
    const noteValue = num(r.returnTotal);
    const { rows, noTaxDetails } = resolveRows(lines, stored, buyer.interState, noteValue);
    const sums = sumRows(rows);

    // A credit note sits on the same side of the books as the bill it corrects.
    const explicit = explicitTaxMode(r);
    let taxClass: RegisterClass;
    let reviewReason: ReviewReason | undefined;
    if (explicit) taxClass = explicit;
    else if (original) { taxClass = original.taxClass; reviewReason = original.reviewReason; }
    else if (noTaxDetails) { taxClass = 'review'; reviewReason = 'no_tax_details'; }
    else taxClass = sums.totalTax > TAX_EPSILON ? 'gst' : 'non_gst';

    return {
        kind: 'credit_note',
        id,
        number: text(r.returnNumber) || id.slice(-8).toUpperCase(),
        date,
        party: text(r.customerName) || original?.party || '',
        ...buyer,
        channel: r.channel === 'b2b' ? 'sale_b2b' : original?.channel ?? 'sale_pos',
        value: noteValue || round2(sums.taxable + sums.totalTax),
        rows,
        ...sums,
        taxClass,
        reviewReason,
        reviewLines: [],
        originalId: text(r.originalOrderId) || undefined,
        originalNumber: text(r.originalOrderNumber) || original?.number,
        originalDate: toIsoDate(r.originalInvoiceDate) ?? original?.date,
        reason: text(r.reason) || undefined,
    };
}

// ── Build ───────────────────────────────────────────────────────────────────

const inRange = (date: string | null, from: string, to: string): date is string =>
    !!date && date >= from && date <= to;

const byDateThenNumber = (a: RegisterDoc, b: RegisterDoc) =>
    a.date.localeCompare(b.date) || a.number.localeCompare(b.number, undefined, { numeric: true });

/** Every invoice and credit note dated inside the period, classified and split by rate. */
export function buildRegisterDocs(input: RegisterInput): RegisterResult {
    const ctx: Context = { sellerGstin: normalizeGstin(input.sellerGstin), productRates: input.productRates };
    const ordersById = new Map(input.orders.map(o => [o.id, o.data]));
    const invoiceCache = new Map<string, RegisterDoc | null>();

    /** The register view of a bill, whatever its date — used to classify the credit notes against it. */
    const invoiceFor = (id: string): RegisterDoc | null => {
        if (invoiceCache.has(id)) return invoiceCache.get(id) ?? null;
        const o = ordersById.get(id);
        const kind = o ? registerBillKind(o) : null;
        const doc = o && kind ? invoiceDoc(id, o, kind, salesReportDate(o) ?? '', ctx) : null;
        invoiceCache.set(id, doc);
        return doc;
    };

    const docs: RegisterDoc[] = [];
    let notBills = 0;
    for (const { id, data } of input.orders) {
        if (!isLiveSalesOrder(data) || !inRange(salesReportDate(data), input.from, input.to)) continue;
        const doc = invoiceFor(id);
        if (doc) docs.push(doc); else notBills++;
    }
    for (const { id, data } of input.returns) {
        if (!isLiveSalesOrder(data)) continue;
        const date = toIsoDate(data.returnDate) ?? erpRecordDate(data.createdAt);
        if (!inRange(date, input.from, input.to)) continue;
        const originalId = text(data.originalOrderId);
        docs.push(creditNoteDoc(id, data, date, ctx, invoiceFor(originalId) ?? undefined, ordersById.get(originalId)));
    }
    return { docs: docs.sort(byDateThenNumber), notBills };
}

/**
 * Products that sit on 0% lines of POS bills in the period. Their own GST %
 * decides whether such a bill is Non-GST or needs review, so only these need
 * to be read from the product master.
 */
export function zeroRateProductIds(orders: RegisterSource<RegisterOrder>[], from: string, to: string): string[] {
    const ids = new Set<string>();
    for (const { data } of orders) {
        if (!isLiveSalesOrder(data) || !inRange(salesReportDate(data), from, to)) continue;
        if (registerBillKind(data) !== 'pos_bill' || explicitTaxMode(data)) continue;
        for (const l of readLines(data.lineItems)) if (l.rate === 0 && l.productId) ids.add(l.productId);
    }
    return [...ids].sort();
}

// ── Registers ───────────────────────────────────────────────────────────────

export function totalsOf(docs: RegisterDoc[]): RegisterTotals {
    const sum = (k: 'value' | 'taxable' | 'cgst' | 'sgst' | 'igst' | 'totalTax') => round2(docs.reduce((s, d) => s + d[k], 0));
    return { count: docs.length, value: sum('value'), taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), totalTax: sum('totalTax') };
}

const lessCredits = (sales: RegisterTotals, credits: RegisterTotals): RegisterTotals => ({
    count: sales.count,
    value: round2(sales.value - credits.value),
    taxable: round2(sales.taxable - credits.taxable),
    cgst: round2(sales.cgst - credits.cgst),
    sgst: round2(sales.sgst - credits.sgst),
    igst: round2(sales.igst - credits.igst),
    totalTax: round2(sales.totalTax - credits.totalTax),
});

function pick(docs: RegisterDoc[], registered: boolean, filter: TaxModeFilter, search: string): RegisterDoc[] {
    const q = search.trim().toLowerCase();
    return docs.filter(d =>
        d.registered === registered
        && (filter === 'all' || d.taxClass === filter)
        && (!q || [d.number, d.party, d.gstin, d.originalNumber].some(v => (v || '').toLowerCase().includes(q))));
}

/** GSTR-1 table 4 (invoices to registered buyers) with the credit notes issued to them. */
export function buildB2BRegister(docs: RegisterDoc[], filter: TaxModeFilter, search = ''): B2BRegister {
    const chosen = pick(docs, true, filter, search);
    const invoices = chosen.filter(d => d.kind === 'invoice');
    const creditNotes = chosen.filter(d => d.kind === 'credit_note');
    const invoiceTotals = totalsOf(invoices), creditTotals = totalsOf(creditNotes);
    return { invoices, creditNotes, invoiceTotals, creditTotals, netTotals: lessCredits(invoiceTotals, creditTotals) };
}

/**
 * GSTR-1 table 7 (B2C Small): bills to buyers without a GSTIN, summed by place
 * of supply and rate, net of the credit notes issued to them in the period.
 */
export function buildB2csRegister(docs: RegisterDoc[], filter: TaxModeFilter, search = ''): B2csRegister {
    const chosen = pick(docs, false, filter, search);
    const bills = chosen.filter(d => d.kind === 'invoice');
    const creditNotes = chosen.filter(d => d.kind === 'credit_note');

    const groups = new Map<string, B2csSummaryRow & { billIds: Set<string> }>();
    for (const d of chosen) {
        const sign = d.kind === 'invoice' ? 1 : -1;
        for (const r of d.rows) {
            const key = `${d.stateCode}|${r.rate}`;
            const g = groups.get(key) ?? {
                stateCode: d.stateCode, placeOfSupply: d.placeOfSupply, rate: r.rate, billCount: 0,
                grossTaxable: 0, creditTaxable: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0, billIds: new Set<string>(),
            };
            if (sign === 1) { g.grossTaxable += r.taxable; g.billIds.add(d.id); } else g.creditTaxable += r.taxable;
            g.cgst += sign * r.cgst;
            g.sgst += sign * r.sgst;
            g.igst += sign * r.igst;
            groups.set(key, g);
        }
    }
    const summary = [...groups.values()]
        .map(({ billIds, ...g }): B2csSummaryRow => {
            const cgst = round2(g.cgst), sgst = round2(g.sgst), igst = round2(g.igst);
            const grossTaxable = round2(g.grossTaxable), creditTaxable = round2(g.creditTaxable);
            return {
                ...g, billCount: billIds.size, grossTaxable, creditTaxable,
                taxable: round2(grossTaxable - creditTaxable), cgst, sgst, igst, totalTax: round2(cgst + sgst + igst),
            };
        })
        .sort((a, b) => a.stateCode.localeCompare(b.stateCode) || a.rate - b.rate);

    const billTotals = totalsOf(bills), creditTotals = totalsOf(creditNotes);
    return { summary, bills, creditNotes, billTotals, creditTotals, netTotals: lessCredits(billTotals, creditTotals) };
}

/** Documents on one side (registered buyers or not) that could not be settled as GST or Non-GST, or carry a 0% line to check. */
export function reviewDocs(docs: RegisterDoc[], registered: boolean): RegisterDoc[] {
    return docs.filter(d => d.registered === registered && (d.taxClass === 'review' || d.reviewLines.length > 0));
}

// ── Period ──────────────────────────────────────────────────────────────────

export type RegisterPeriodMode = 'month' | 'fy' | 'range';

export interface RegisterPeriod {
    /** Inclusive 'YYYY-MM-DD' bounds. */
    from: string;
    to: string;
    /** 'December 2026', 'FY 2026-27', '01 Dec 2026 to 15 Dec 2026' */
    label: string;
    /** File-name safe. */
    slug: string;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n: number) => String(n).padStart(2, '0');
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The period a register covers.
 *   month  the calendar month picked on the page
 *   fy     the financial year (1 April – 31 March) that month falls in
 *   range  the two dates typed in; a blank end is left open
 */
export function resolveRegisterPeriod(
    mode: RegisterPeriodMode, year: number, monthIndex: number, customFrom = '', customTo = '',
): RegisterPeriod {
    if (mode === 'fy') {
        const start = monthIndex >= 3 ? year : year - 1;
        const tag = `${start}-${String(start + 1).slice(-2)}`;
        return { from: `${start}-04-01`, to: `${start + 1}-03-31`, label: `FY ${tag}`, slug: `FY${tag}` };
    }
    if (mode === 'range') {
        let from = ISO_DAY.test(customFrom) ? customFrom : '';
        let to = ISO_DAY.test(customTo) ? customTo : '';
        if (from && to && from > to) [from, to] = [to, from];
        return {
            from: from || '0000-01-01',
            to: to || '9999-12-31',
            label: !from && !to ? 'All dates' : `${from ? formatIsoDate(from) : 'Start'} to ${to ? formatIsoDate(to) : 'Today'}`,
            slug: !from && !to ? 'all' : `${from || 'start'}_to_${to || 'today'}`,
        };
    }
    const month = `${year}-${pad(monthIndex + 1)}`;
    const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${pad(lastDay)}`, label: `${MONTH_NAMES[monthIndex]} ${year}`, slug: month };
}
