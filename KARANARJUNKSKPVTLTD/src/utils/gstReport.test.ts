import { expect, it } from 'vitest';
import { gstInvoiceFigures } from './gstReport';

it('uses the saved POS gross and the actual line rates on mixed invoices', () => {
    const result = gstInvoiceFigures({ grandTotal: 210, lineItems: [{ amount: 105, gstPct: 5 }, { amount: 112, gstPct: 12 }] });
    expect(result).toMatchObject({ netAmount: 210, taxableValue: 200, totalTax: 17, cgst: 8.5, sgst: 8.5 });
    expect([...result.rates.keys()]).toEqual([5, 12]);
});
it('does not invent a rate for missing tax data or replace posted totals', () => {
    expect(gstInvoiceFigures({ grandTotal: 420 })).toMatchObject({ netAmount: 420, missingTax: true });
    expect(gstInvoiceFigures({ taxableValue: 100, igst: 12, lineItems: [{ amount: 105, gstPct: 5 }] }))
        .toMatchObject({ totalTax: 12, netAmount: 112, cgst: 0, sgst: 0, missingTax: false });
});
