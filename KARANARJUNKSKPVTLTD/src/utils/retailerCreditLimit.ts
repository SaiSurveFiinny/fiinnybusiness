/**
 * Retailer-level B2B credit limit — pure helpers (no Firestore, no React).
 *
 * Settings live on the retailer document itself:
 *   creditLimit:     number ≥ 0 (₹), or null / absent = no limit configured
 *   creditLimitType: 'hard' | 'soft', or null / absent
 *
 * The limit applies to the retailer's TOTAL outstanding B2B balance, never to a
 * single invoice. The balance is NOT recalculated here: both the current and
 * the projected figures come from computeRetailerFinancials — the same formula
 * behind Outstanding Dues on the Partner Worklist / Retailer Details and the
 * Outstanding Statement — so a credit check can never disagree with them:
 *
 *   Outstanding = max(0, Σ live salesOrders net of B2B returns/credit notes
 *                        − Σ retailers/{id}/payments)
 *
 * The projection simply adds the proposed invoice (and the Cash auto-payment
 * B2BInvoicePage records for it) to the retailer's real orders and payments,
 * replacing the invoice's saved version when an existing invoice is edited.
 */
import { computeRetailerFinancials, type RetailerSalesOrder } from './retailerFinancials';
import { checkNonNegativeNumber } from './supplierValidators';

export type CreditLimitType = 'hard' | 'soft';

export interface RetailerCreditSettings {
    creditLimit: number;
    creditLimitType: CreditLimitType;
}

/** Largest limit the forms accept (₹10,000 crore) — guards against typos. */
export const MAX_CREDIT_LIMIT = 100_000_000_000;

const toPaise = (n: number) => Math.round(n * 100);

/**
 * The retailer's configured credit settings, or null when none are configured
 * (no limit, a blank limit, or malformed values). Null means: behave exactly
 * as before this feature existed.
 */
export function readCreditSettings(r: { creditLimit?: unknown; creditLimitType?: unknown } | null | undefined): RetailerCreditSettings | null {
    if (!r) return null;
    const { creditLimit, creditLimitType } = r;
    if (creditLimit === null || creditLimit === undefined || creditLimit === '') return null;
    if (typeof creditLimit !== 'number' && typeof creditLimit !== 'string') return null;
    if (typeof creditLimit === 'string' && !creditLimit.trim()) return null;
    const limit = Number(creditLimit);
    if (!Number.isFinite(limit) || limit < 0) return null;
    if (creditLimitType !== 'hard' && creditLimitType !== 'soft') return null;
    return { creditLimit: limit, creditLimitType };
}

/**
 * Validate the Credit Limit (₹) form input. Blank = no limit (value null).
 * Reuses the supplier form's non-negative-number check, then adds the money
 * rules a limit needs: at most 2 decimals and a sane upper bound.
 */
export function parseCreditLimitInput(raw: string): { valid: true; value: number | null } | { valid: false; error: string } {
    const v = (raw ?? '').trim();
    if (!v) return { valid: true, value: null };
    const base = checkNonNegativeNumber(v, 'Credit Limit');
    if (!base.valid) return { valid: false, error: base.error || 'Enter a valid credit limit' };
    if (v.includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$|^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$/.test(v))
        return { valid: false, error: 'Check the comma placement in the credit limit' };
    const plain = v.replace(/,/g, '');
    const n = Number(plain);
    if (!Number.isFinite(n) || !/^\d+(\.\d+)?$/.test(plain)) return { valid: false, error: 'Credit Limit must be a plain amount in rupees, e.g. 50000' };
    if (!/^\d+(\.\d{1,2})?$/.test(plain)) return { valid: false, error: 'Credit Limit can have at most 2 decimal places' };
    if (n > MAX_CREDIT_LIMIT) return { valid: false, error: 'Credit Limit is too large' };
    return { valid: true, value: n };
}

/** The Firestore fields for a validated limit. A blank limit clears both fields. */
export function creditSettingsFields(limit: number | null, type: CreditLimitType): { creditLimit: number | null; creditLimitType: CreditLimitType | null } {
    return limit === null ? { creditLimit: null, creditLimitType: null } : { creditLimit: limit, creditLimitType: type };
}

/** The money-relevant part of the invoice about to be saved. */
export interface ProposedInvoice {
    /** Invoice total as it will be saved (grandTotal). */
    grandTotal: number;
    /** Status as it will be saved ('confirmed', 'paid', or a preserved status on edit). */
    status: string;
    /** Amount B2BInvoicePage records as a payment entry for this invoice (Cash mode), else 0. */
    upfrontPayment: number;
    /** Set when editing a saved invoice: its saved version is replaced, not added to. */
    editingOrderId?: string;
}

type PaymentEntry = { amount?: number | string; orderId?: string; source?: string };

/**
 * Current and projected outstanding for the retailer, both from
 * computeRetailerFinancials.
 *
 * `orders` / `payments` must be the retailer's own salesOrders
 * (where retailerId == id) and retailers/{id}/payments entries.
 */
export function projectRetailerOutstanding(
    orders: RetailerSalesOrder[],
    payments: PaymentEntry[],
    proposed: ProposedInvoice,
): { current: number; projected: number } {
    const current = computeRetailerFinancials(orders, payments).outstanding;

    const editId = proposed.editingOrderId;
    const nextOrders: RetailerSalesOrder[] = [
        ...(editId ? orders.filter(o => o.id !== editId) : orders),
        { id: editId || '__proposed__', invoiceType: 'B2B_GST', grandTotal: proposed.grandTotal, status: proposed.status,
          returnTotal: editId ? orders.find(o => o.id === editId)?.returnTotal : 0 },
    ];
    // The save keeps exactly one 'b2b_invoice_cash' entry per invoice (Cash mode)
    // and removes it otherwise, so the edited invoice's old one is replaced.
    const nextPayments: PaymentEntry[] = [
        ...(editId ? payments.filter(p => !(p.orderId === editId && p.source === 'b2b_invoice_cash')) : payments),
        ...(proposed.upfrontPayment > 0 ? [{ amount: proposed.upfrontPayment }] : []),
    ];
    const projected = computeRetailerFinancials(nextOrders, nextPayments).outstanding;
    return { current, projected };
}

export interface CreditLimitEvaluation {
    settings: RetailerCreditSettings;
    current: number;
    projected: number;
    /** What the invoice adds to the outstanding (≤ 0 when it adds nothing). */
    increase: number;
    /** Headroom left under the limit before this invoice (never negative). */
    available: number;
    /** Projected above the limit by this much (0 when within). */
    excess: number;
    /** The retailer is already above the limit before this invoice. */
    alreadyOver: boolean;
    /**
     * This invoice raises the outstanding AND takes it above the limit.
     * An invoice that adds nothing to the outstanding (e.g. fully paid in Cash,
     * or covered by credit on the account) never trips the limit.
     */
    exceeds: boolean;
    /** Hard limit exceeded — the save must not happen. */
    blocks: boolean;
    /** Soft limit exceeded — warn, then let the user continue. */
    warns: boolean;
}

export function evaluateCreditLimit(settings: RetailerCreditSettings, current: number, projected: number): CreditLimitEvaluation {
    const limitP = toPaise(settings.creditLimit);
    const currentP = toPaise(current);
    const projectedP = toPaise(projected);
    const exceeds = projectedP > limitP && projectedP > currentP;
    return {
        settings,
        current,
        projected,
        increase: (projectedP - currentP) / 100,
        available: Math.max(0, limitP - currentP) / 100,
        excess: Math.max(0, projectedP - limitP) / 100,
        alreadyOver: currentP > limitP,
        exceeds,
        blocks: exceeds && settings.creditLimitType === 'hard',
        warns: exceeds && settings.creditLimitType === 'soft',
    };
}

export const formatINR = (n: number): string =>
    `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** The message shown when a save is blocked (hard) or needs confirmation (soft). */
export function creditLimitMessage(retailerName: string, e: CreditLimitEvaluation): string {
    const lines = [
        `Credit limit: ${formatINR(e.settings.creditLimit)} (${e.settings.creditLimitType === 'hard' ? 'Hard' : 'Soft'} Limit)`,
        `Current outstanding: ${formatINR(e.current)}`,
        `Outstanding after this invoice: ${formatINR(e.projected)}`,
        `Over the limit by: ${formatINR(e.excess)}`,
    ].join('\n');
    const who = retailerName.trim() || 'this retailer';
    return e.blocks
        ? `This invoice cannot be saved: it would take ${who}'s outstanding above their Hard credit limit.\n\n${lines}\n\nCollect a payment, reduce the invoice, bill it as Cash, or ask an admin to raise the limit. No invoice was saved and no invoice number was used.`
        : `Credit limit warning: this invoice takes ${who}'s outstanding above their Soft credit limit.\n\n${lines}\n\nPress OK to save anyway, or Cancel to go back.`;
}
