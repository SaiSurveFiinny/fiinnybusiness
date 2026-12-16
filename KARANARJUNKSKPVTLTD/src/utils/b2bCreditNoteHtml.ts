/**
 * Printable GST Credit Note for a B2B Sales Return (returns doc, channel 'b2b').
 * Rendered into the shared print window used by B2B invoice reprints
 * (printB2BInvoice.openInvoicePrintWindow). Presentation only: reads the saved
 * return document and never recalculates or writes anything.
 */
import type { InvoiceTemplateBranding } from '../types/invoiceTemplate';

export interface B2BCreditNoteDoc {
    /** 'value' = credit note without a goods return (utils/b2bValueCreditNote.ts); absent on a Sales Return. */
    noteKind?: string;
    returnNumber?: string;
    returnDate?: string;
    originalOrderNumber?: string;
    originalInvoiceDate?: string;
    originalInvoiceTotal?: number;
    customerName?: string;
    buyerGstin?: string;
    buyerAddress?: string;
    phoneNumber?: string;
    reason?: string;
    notes?: string;
    taxableReturn?: number;
    cgstReturn?: number;
    sgstReturn?: number;
    totalTaxReturn?: number;
    roundOff?: number;
    returnTotal?: number;
    lineItems?: {
        productName?: string;
        hsnCode?: string;
        batchNo?: string;
        gstPct?: number;
        unitValue?: number;
        returnQty?: number;
        unit?: string;
        taxable?: number;
        tax?: number;
        amount?: number;
    }[];
}

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (n: unknown) => (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function renderB2BCreditNoteHtml(ret: B2BCreditNoteDoc, branding: Partial<InvoiceTemplateBranding> | null): string {
    const b = branding || {};
    // A credit note without a goods return has no quantity or rate to show: it lists the credit per item.
    const valueOnly = ret.noteKind === 'value';
    const rows = valueOnly ? (ret.lineItems || []).map((li, i) => `
        <tr>
          <td class="c">${i + 1}</td>
          <td>${esc(li.productName)}</td>
          <td class="c">${esc(li.hsnCode || '')}</td>
          <td class="c">${esc(li.gstPct ?? 0)}%</td>
          <td class="r">${money(li.taxable)}</td>
          <td class="r">${money(li.tax ?? (Number(li.amount) || 0) - (Number(li.taxable) || 0))}</td>
          <td class="r">${money(li.amount)}</td>
        </tr>`).join('') : (ret.lineItems || []).map((li, i) => `
        <tr>
          <td class="c">${i + 1}</td>
          <td>${esc(li.productName)}</td>
          <td class="c">${esc(li.hsnCode || '')}</td>
          <td class="c">${esc(li.batchNo || '')}</td>
          <td class="c">${esc(li.returnQty)} ${esc(li.unit || '')}</td>
          <td class="r">${money(li.unitValue)}</td>
          <td class="c">${esc(li.gstPct ?? 0)}%</td>
          <td class="r">${money(li.taxable)}</td>
          <td class="r">${money(li.amount)}</td>
        </tr>`).join('');

    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Credit Note ${esc(ret.returnNumber)}</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; margin: 0; font-size: 12px; }
  .wrap { border: 1px solid #222; padding: 10px; }
  .head { display: flex; justify-content: space-between; gap: 12px; border-bottom: 1px solid #222; padding-bottom: 8px; }
  .biz { font-size: 18px; font-weight: 700; }
  .title { text-align: center; font-size: 16px; font-weight: 800; letter-spacing: .08em; margin: 8px 0; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; border-bottom: 1px solid #222; padding-bottom: 8px; margin-bottom: 8px; }
  .lbl { color: #444; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #444; padding: 4px 5px; }
  th { background: #f1f1f1; font-size: 11px; }
  .c { text-align: center; } .r { text-align: right; }
  .tot { margin-top: 8px; margin-left: auto; width: 300px; }
  .tot td { border: none; padding: 2px 4px; }
  .grand td { border-top: 1px solid #222; font-weight: 800; font-size: 14px; }
  .foot { display: flex; justify-content: space-between; margin-top: 28px; font-size: 11px; }
</style></head><body><div class="wrap">
  <div class="head">
    <div>
      <div class="biz">${esc(b.businessName || '')}</div>
      <div>${esc(b.address || '')}</div>
      ${b.gstin ? `<div>GSTIN: <strong>${esc(b.gstin)}</strong></div>` : ''}
      ${b.contact ? `<div>Contact: ${esc(b.contact)}</div>` : ''}
    </div>
    <div class="r">
      <div class="lbl">Credit Note No.</div><div><strong>${esc(ret.returnNumber)}</strong></div>
      <div class="lbl" style="margin-top:4px">Date</div><div>${esc(ret.returnDate)}</div>
    </div>
  </div>
  <div class="title">${valueOnly ? 'CREDIT NOTE' : 'CREDIT NOTE (SALES RETURN)'}</div>
  <div class="meta">
    <div>
      <div class="lbl">Issued to</div>
      <div><strong>${esc(ret.customerName)}</strong></div>
      ${ret.buyerAddress ? `<div>${esc(ret.buyerAddress)}</div>` : ''}
      ${ret.buyerGstin ? `<div>GSTIN: ${esc(ret.buyerGstin)}</div>` : ''}
      ${ret.phoneNumber ? `<div>Contact: ${esc(ret.phoneNumber)}</div>` : ''}
    </div>
    <div>
      <div class="lbl">Against Tax Invoice</div>
      <div><strong>${esc(ret.originalOrderNumber)}</strong>${ret.originalInvoiceDate ? ` dated ${esc(ret.originalInvoiceDate)}` : ''}</div>
      <div>Invoice value: ₹${money(ret.originalInvoiceTotal)}</div>
      ${ret.reason ? `<div>Reason: ${esc(ret.reason)}</div>` : ''}
    </div>
  </div>
  <table>
    <thead><tr>
      ${valueOnly
        ? '<th>#</th><th>Item</th><th>HSN</th><th>GST %</th><th>Taxable</th><th>GST</th><th>Credit (incl. GST)</th>'
        : '<th>#</th><th>Item</th><th>HSN</th><th>Batch</th><th>Qty</th><th>Rate (incl. GST)</th><th>GST</th><th>Taxable</th><th>Amount</th>'}
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <table class="tot">
    <tr><td>Taxable value</td><td class="r">₹${money(ret.taxableReturn)}</td></tr>
    <tr><td>CGST</td><td class="r">₹${money(ret.cgstReturn)}</td></tr>
    <tr><td>SGST</td><td class="r">₹${money(ret.sgstReturn)}</td></tr>
    ${Math.abs(Number(ret.roundOff) || 0) >= 0.005 ? `<tr><td>Round off</td><td class="r">₹${money(ret.roundOff)}</td></tr>` : ''}
    <tr class="grand"><td>Credit Note Total</td><td class="r">₹${money(ret.returnTotal)}</td></tr>
  </table>
  ${ret.notes ? `<div style="margin-top:8px">Notes: ${esc(ret.notes)}</div>` : ''}
  <div style="margin-top:8px;font-size:11px">This credit has been adjusted against the account of the party named above.</div>
  <div class="foot"><div>Receiver's signature</div><div>For ${esc(b.businessName || '')}<br><br>${esc(b.signatureName || 'Authorised Signatory')}</div></div>
</div></body></html>`;
}
