/**
 * Printable Debit Note to a supplier (supplierDebitNotes document). Rendered
 * into the shared print window (printB2BInvoice.openInvoicePrintWindow), in the
 * same plain layout as the B2B credit note. Presentation only: reads the saved
 * note and never recalculates or writes anything. English on purpose — the
 * document goes to the supplier and the accountant.
 */
import type { InvoiceTemplateBranding } from '../types/invoiceTemplate';
import type { SupplierDebitNote } from './supplierDebitNote';

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (n: unknown) => (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function renderSupplierDebitNoteHtml(note: SupplierDebitNote, branding: Partial<InvoiceTemplateBranding> | null): string {
    const b = branding || {};
    const goods = note.noteKind === 'goods';
    const rows = (note.lines || []).map((l, i) => (goods ? `
        <tr>
          <td class="c">${i + 1}</td>
          <td>${esc(l.productName)}</td>
          <td class="c">${esc(l.batchNumber || '')}</td>
          <td class="c">${esc(l.returnQty)}</td>
          <td class="r">${money(l.rateWithoutGst)}</td>
          <td class="c">${esc(l.gstPct ?? 0)}%</td>
          <td class="r">${money(l.taxable)}</td>
          <td class="r">${money(l.gst)}</td>
          <td class="r">${money(l.amount)}</td>
        </tr>` : `
        <tr>
          <td class="c">${i + 1}</td>
          <td>${esc(l.productName)}</td>
          <td class="c">${esc(l.batchNumber || '')}</td>
          <td class="c">${esc(l.gstPct ?? 0)}%</td>
          <td class="r">${money(l.taxable)}</td>
          <td class="r">${money(l.gst)}</td>
          <td class="r">${money(l.amount)}</td>
        </tr>`)).join('');

    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Debit Note ${esc(note.noteNumber)}</title>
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
  .gap { margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #444; padding: 4px 5px; }
  th { background: #f1f1f1; font-size: 11px; }
  .c { text-align: center; } .r { text-align: right; }
  .tot { margin-top: 8px; margin-left: auto; width: 300px; }
  .tot td { border: none; padding: 2px 4px; }
  .grand td { border-top: 1px solid #222; font-weight: 800; font-size: 14px; }
  .note { margin-top: 8px; }
  .small { margin-top: 8px; font-size: 11px; }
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
      <div class="lbl">Debit Note No.</div><div><strong>${esc(note.noteNumber)}</strong></div>
      <div class="lbl gap">Date</div><div>${esc(note.noteDate)}</div>
    </div>
  </div>
  <div class="title">${goods ? 'DEBIT NOTE (PURCHASE RETURN)' : 'DEBIT NOTE'}</div>
  <div class="meta">
    <div>
      <div class="lbl">Issued to (supplier)</div>
      <div><strong>${esc(note.supplierName)}</strong></div>
      ${note.supplierGstin ? `<div>GSTIN: ${esc(note.supplierGstin)}</div>` : ''}
    </div>
    <div>
      <div class="lbl">Against purchase bill</div>
      <div><strong>${esc(note.purchaseInvoiceNumber)}</strong>${note.purchaseInvoiceDate ? ` dated ${esc(note.purchaseInvoiceDate)}` : ''}</div>
      ${note.internalPurchaseId ? `<div>Our purchase ID: ${esc(note.internalPurchaseId)}</div>` : ''}
      ${note.reason ? `<div>Reason: ${esc(note.reason)}</div>` : ''}
    </div>
  </div>
  <table>
    <thead><tr>
      ${goods
        ? '<th>#</th><th>Item</th><th>Batch</th><th>Qty returned</th><th>Rate (excl. GST)</th><th>GST %</th><th>Taxable</th><th>GST</th><th>Amount</th>'
        : '<th>#</th><th>Item</th><th>Batch</th><th>GST %</th><th>Taxable</th><th>GST</th><th>Debit (incl. GST)</th>'}
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <table class="tot">
    <tr><td>Taxable value</td><td class="r">₹${money(note.taxableAmount)}</td></tr>
    <tr><td>GST</td><td class="r">₹${money(note.gstAmount)}</td></tr>
    <tr class="grand"><td>Debit Note Total</td><td class="r">₹${money(note.totalAmount)}</td></tr>
  </table>
  ${note.notes ? `<div class="note">Notes: ${esc(note.notes)}</div>` : ''}
  <div class="small">This amount has been debited to your account with us${goods ? ' for the goods returned as listed above' : ''}. Please issue your credit note for the same.</div>
  <div class="foot"><div>Supplier's acknowledgement</div><div>For ${esc(b.businessName || '')}<br><br>${esc(b.signatureName || 'Authorised Signatory')}</div></div>
</div></body></html>`;
}
