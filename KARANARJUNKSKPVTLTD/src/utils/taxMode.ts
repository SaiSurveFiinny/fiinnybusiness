/**
 * GST vs Non-GST — the one rule every report and note uses to decide which
 * side of the books a bill belongs to.
 *
 * No billing screen saves this distinction today, so it is derived: a bill that
 * charges tax is a GST bill, a bill that charges none is a Non-GST bill (bill
 * of supply). When a document carries an explicit `taxMode`, that wins — so a
 * later "GST firm / Non-GST firm" switch on the billing screens needs no change
 * here, only to save the field.
 */

export type TaxMode = 'gst' | 'non_gst';
export type TaxModeFilter = 'all' | TaxMode;

const NON_GST_VALUES = new Set(['non_gst', 'nongst', 'no_gst', 'bill_of_supply']);

/** Tax below half a paisa is rounding dust, not a charge. */
const TAX_EPSILON = 0.005;

/** The mode saved on the document, or null when none (or an unknown value) was saved. */
export function explicitTaxMode(bill: { taxMode?: unknown } | null | undefined): TaxMode | null {
    const raw = String(bill?.taxMode ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (raw === 'gst') return 'gst';
    return NON_GST_VALUES.has(raw) ? 'non_gst' : null;
}

/** GST or Non-GST for one bill, given the total tax it charges. */
export function billTaxMode(bill: { taxMode?: unknown } | null | undefined, totalTax: number): TaxMode {
    return explicitTaxMode(bill) ?? (totalTax > TAX_EPSILON ? 'gst' : 'non_gst');
}

export const matchesTaxMode = (mode: TaxMode, filter: TaxModeFilter): boolean =>
    filter === 'all' || filter === mode;
