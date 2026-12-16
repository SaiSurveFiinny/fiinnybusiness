import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { InvoiceTemplate, InvoiceTemplateBranding } from '../types/invoiceTemplate';

export interface InvoiceData {
    order?: any;           // single order
    orders?: any[];        // multiple orders (outstanding invoice)
    retailer: any;
    invoiceNumber?: string;
    isOutstanding?: boolean;
    /** PDF only: colour of the total line. Black when absent. */
    totalColor?: [number, number, number];
    /**
     * PDF only, Outstanding Statement: how many leading `orders` are real orders;
     * the rest are account-level adjustments. Adds the total rows to the table.
     */
    orderCount?: number;
}

// ── Helpers ────────────────────────────────────────────────────
function getFieldValue(field: any, data: any, isPdf = false): string {
    const raw = data[field.sourceKey];
    if (raw === undefined || raw === null || raw === '') return '—';
    if (field.isCurrency) return `${isPdf ? 'Rs.' : '₹'} ${Number(raw).toLocaleString('en-IN')}`;
    return String(raw);
}

function formatDate(d?: Date) {
    return (d || new Date()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/**
 * jsPDF's built-in fonts (Helvetica/Times/Courier) only support WinAnsi
 * (Latin-1) encoding — any character outside that range (₹, →, ·, smart
 * quotes, em/en dashes) corrupts the whole text run instead of just that
 * glyph. Swap the common offenders for ASCII equivalents before handing
 * strings to jsPDF/autoTable.
 */
function pdfSafe(s: string): string {
    return s
        .replace(/₹/g, 'Rs.')
        .replace(/→/g, '->')
        .replace(/[·•]/g, '-')
        .replace(/[’‘]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/[–—]/g, '-');
}

// ── Outstanding Statement footer (PDF) ─────────────────────────
const PAGE_LEFT = 14;
const PAGE_RIGHT = 196;
const PAGE_TOP = 20;
const PAGE_BOTTOM = 283;

/** Also turns a floating-point -0 into 0, so a cleared statement never prints "Rs. -0". */
const round2 = (n: number) => Math.round(n * 100) / 100 + 0;

/** A printed footer line: a label column with its text beside it, or full-width text when there is no label. */
interface FooterRow { label: string; text: string }

const textLines = (s?: string) => String(s ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);

/**
 * Bank details are free text (Invoice Settings), typed or pasted from a sheet:
 * "Label: value", "Label - value" or "Label<tab>value". Lines in any other
 * form are kept whole. A repeated "Bank Details" heading is dropped, as the
 * section already has one.
 */
function bankRows(bankDetails?: string): FooterRow[] {
    return textLines(bankDetails).flatMap((line): FooterRow[] => {
        const rest = line.replace(/^bank details\s*(?::|-|\t|\s{2,}|$)\s*/i, '');
        if (!rest) return [];
        const m = rest.match(/^(.{1,60}?)\s*(?::|\t|\s{2,}|\s[-–—]\s)\s*(.+)$/);
        return [m ? { label: pdfSafe(m[1]), text: pdfSafe(m[2]) } : { label: '', text: pdfSafe(rest.replace(/\s+/g, ' ')) }];
    });
}

/**
 * One row per term, keeping the numbers already typed. Text with no numbers at
 * all is numbered per line, as on the B2B invoice (renderInvoice.ts); otherwise
 * an unnumbered line continues the term above it.
 */
function termRows(terms?: string): FooterRow[] {
    const lines = textLines(terms).filter(l => !/^terms\s*(&|and)\s*conditions\s*:?$/i.test(l));
    const parsed = lines.map(l => l.match(/^(\(?\d{1,2}[.)])\s*(.+)$/));
    if (!parsed.some(Boolean)) return lines.map((l, i) => ({ label: `${i + 1}.`, text: pdfSafe(l) }));
    const rows: FooterRow[] = [];
    lines.forEach((l, i) => {
        const m = parsed[i];
        if (m) rows.push({ label: m[1], text: pdfSafe(m[2]) });
        else if (rows.length) rows[rows.length - 1].text += ` ${pdfSafe(l)}`;
        else rows.push({ label: '', text: pdfSafe(l) });
    });
    return rows;
}

/**
 * Bank Details (left) and Terms & Conditions (right), then the signatory.
 * Every position follows the measured height of what is above it, and content
 * that does not fit moves to the next page.
 */
function drawStatementFooter(doc: jsPDF, branding: InvoiceTemplateBranding, startY: number) {
    const GAP = 10, LINE = 3.8, ROW_GAP = 1, HEAD = 5.5;
    const sections = [
        { title: 'Bank Details', rows: bankRows(branding.bankDetails) },
        { title: 'Terms & Conditions', rows: termRows(branding.terms) },
    ].filter(s => s.rows.length > 0);
    const width = sections.length > 1 ? (PAGE_RIGHT - PAGE_LEFT - GAP) / 2 : PAGE_RIGHT - PAGE_LEFT;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const blocks = sections.map(({ title, rows }, i) => {
        const labelWidth = Math.min(Math.max(...rows.map(r => r.label ? doc.getTextWidth(r.label) + 3 : 0)), width * 0.45);
        const lines = rows.flatMap(r => {
            const indent = r.label ? labelWidth : 0;
            const label: string[] = r.label ? doc.splitTextToSize(r.label, labelWidth - 2) : [];
            const text: string[] = doc.splitTextToSize(r.text, width - indent);
            const count = Math.max(label.length, text.length);
            return Array.from({ length: count }, (_, n) => ({
                label: label[n] ?? '', text: text[n] ?? '', indent,
                height: LINE + (n === count - 1 ? ROW_GAP : 0),
            }));
        });
        return { title, lines, x: PAGE_LEFT + i * (width + GAP), height: HEAD + lines.reduce((s, l) => s + l.height, 0) };
    });

    let y = startY;
    if (blocks.length > 0) {
        const height = Math.max(...blocks.map(b => b.height));
        // Keep the two columns together, unless they are taller than a whole page.
        if (y + height > PAGE_BOTTOM && PAGE_TOP + height <= PAGE_BOTTOM) { doc.addPage(); y = PAGE_TOP; }

        doc.setDrawColor(200, 200, 200);
        doc.setLineWidth(0.2);
        doc.line(PAGE_LEFT, y - 6, PAGE_RIGHT, y - 6);

        const startPage = doc.getCurrentPageInfo().pageNumber;
        let end = { page: startPage, y };
        for (const b of blocks) {
            let page = startPage;
            let by = y;
            doc.setPage(page);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(9);
            doc.setTextColor(0, 0, 0);
            doc.text(b.title, b.x, by);
            by += HEAD;
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            for (const l of b.lines) {
                if (by > PAGE_BOTTOM) {
                    if (page === doc.getNumberOfPages()) doc.addPage();
                    doc.setPage(++page);
                    by = PAGE_TOP;
                }
                doc.setTextColor(110, 110, 110);
                if (l.label) doc.text(l.label, b.x, by);
                doc.setTextColor(50, 50, 50);
                if (l.text) doc.text(l.text, b.x + l.indent, by);
                by += l.height;
            }
            if (page > end.page || (page === end.page && by > end.y)) end = { page, y: by };
        }
        doc.setPage(end.page);
        y = end.y;
    }

    if (branding.signatureName) {
        const SIGN_WIDTH = 56;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        const name: string[] = doc.splitTextToSize(pdfSafe(branding.signatureName), SIGN_WIDTH);
        // Room to sign, the line, then the label and name centred under it. The
        // signing room shrinks a little before the block moves to a new page.
        const below = 10 + (name.length - 1) * 4;
        if (y + 12 + below > PAGE_BOTTOM) { doc.addPage(); y = PAGE_TOP; }
        const lineY = Math.min(y + 20, PAGE_BOTTOM - below);
        const centre = PAGE_RIGHT - SIGN_WIDTH / 2;
        doc.setDrawColor(60, 60, 60);
        doc.setLineWidth(0.3);
        doc.line(PAGE_RIGHT - SIGN_WIDTH, lineY, PAGE_RIGHT, lineY);
        doc.setTextColor(60, 60, 60);
        doc.setFont('helvetica', 'normal');
        doc.text('Authorised Signatory', centre, lineY + 5, { align: 'center' });
        doc.setFont('helvetica', 'bold');
        name.forEach((n, i) => doc.text(n, centre, lineY + 10 + i * 4, { align: 'center' }));
    }
}

// ── PDF Generator ─────────────────────────────────────────────
export function generateInvoicePDF(
    template: InvoiceTemplate,
    branding: InvoiceTemplateBranding,
    data: InvoiceData
) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const { retailer, order, orders, isOutstanding } = data;
    const allOrders = orders || (order ? [order] : []);
    const invNo = data.invoiceNumber || `INV-${(order?.id || Date.now().toString()).substring(0, 6).toUpperCase()}`;
    const visibleFields = template.fields.filter(f => f.show).sort((a, b) => a.order - b.order);

    // ── Header ──
    doc.setFontSize(22);
    doc.setTextColor(40, 167, 69);
    doc.text(branding.businessName || 'Business', 14, 20);

    doc.setFontSize(9);
    doc.setTextColor(100, 100, 100);
    doc.text(branding.address || '', 14, 27, { maxWidth: 110 });

    if (branding.gstin || branding.licenseNumbers) {
        const items = [branding.gstin && `GSTIN: ${branding.gstin}`, branding.licenseNumbers && `LIC: ${branding.licenseNumbers}`].filter(Boolean);
        doc.text(items.join('   '), 14, 34);
    }

    if (branding.logoUrl) {
        try {
            doc.addImage(branding.logoUrl, 'PNG', 160, 10, 36, 18);
        } catch { /* skip if invalid */ }
    }

    let yOffset = 44;

    // ── Invoice Type Banner ──
    doc.setFontSize(14);
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text(isOutstanding ? 'OUTSTANDING STATEMENT' : template.name.toUpperCase(), 14, yOffset);
    doc.setFont('helvetica', 'normal');

    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    doc.text(`Invoice No: ${invNo}`, 14, yOffset + 7);
    doc.text(`Date: ${formatDate()}`, 14, yOffset + 12);

    // ── Billed To ──
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text('Billed To:', 125, yOffset);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0, 0, 0);
    doc.text(retailer?.name || '—', 125, yOffset + 6, { maxWidth: 70 });
    // On the statement, a wrapped name or address pushes the lines below it down instead of printing over them.
    const wrapped = (s: string, lineHeight: number) => isOutstanding ? (doc.splitTextToSize(s, 70).length - 1) * lineHeight : 0;
    let billY = yOffset + wrapped(retailer?.name || '—', 4.1);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    if (retailer?.number) doc.text(`Ph: ${retailer.number}`, 125, billY + 11);
    const addr = [retailer?.atPost, retailer?.taluka, retailer?.district].filter(Boolean).join(', ');
    if (addr) doc.text(addr, 125, billY + 16, { maxWidth: 70 });
    billY += wrapped(addr, 3.7);
    if (retailer?.gstin) doc.text(`GSTIN: ${retailer.gstin}`, 125, billY + 22);

    yOffset = isOutstanding ? billY + (retailer?.gstin ? 30 : 25) : yOffset + 34;

    // ── Table ──
    const head = visibleFields.map(f => f.label);
    const rows: { cells: string[]; amountColor?: [number, number, number]; isTotal?: boolean }[] = allOrders.map(ord => ({
        // Non-breaking space: a wrapped statement label must not split "Rs." from its amount.
        cells: visibleFields.map(f => isOutstanding ? getFieldValue(f, ord, true).replace(/Rs\. /g, 'Rs.\u00a0') : getFieldValue(f, ord, true)),
        amountColor: ord.amountColor,
    }));
    const totalAmt = allOrders.reduce((s, o) => s + (Number(o.amount) || 0), 0);

    // Statement totals: the orders' own totals right after them, then (only when
    // account-level adjustments follow) the net amount. Display only: summed from
    // the same rows as the total line below, which never sees these two rows.
    const orderCount = isOutstanding ? data.orderCount ?? 0 : 0;
    if (orderCount > 0) {
        const sumOf = (key: string) => round2(allOrders.slice(0, orderCount).reduce((s, o) => s + (Number(o[key]) || 0), 0));
        const totalRow = (label: string, valueOf: (key: string) => number | null) => visibleFields.map((f, i) => {
            const value = f.isCurrency ? valueOf(f.sourceKey) : null;
            return i === 0 ? label : value === null ? '' : getFieldValue(f, { [f.sourceKey]: value }, true);
        });
        rows.splice(orderCount, 0, { cells: totalRow(`Total (${orderCount} order${orderCount !== 1 ? 's' : ''})`, sumOf), isTotal: true });
        if (allOrders.length > orderCount) {
            rows.push({ cells: totalRow('Net Outstanding', key => key === 'amount' ? round2(totalAmt) : null), amountColor: data.totalColor, isTotal: true });
        }
    }

    autoTable(doc, {
        startY: yOffset,
        head: [head],
        body: rows.map(r => r.cells),
        theme: 'grid',
        headStyles: { fillColor: [40, 167, 69], fontStyle: 'bold' },
        margin: { left: 14, right: 14 },
        styles: { fontSize: 9 },
        rowPageBreak: isOutstanding ? 'avoid' : 'auto',
        columnStyles: { [visibleFields.length - 1]: { fontStyle: 'bold' } },
        didParseCell: (hook) => {
            // Statement: dates and amounts stay on one line; a long adjustment label wraps in the first column instead.
            if (isOutstanding && hook.column.index > 0) hook.cell.styles.cellWidth = 'wrap';
            const row = hook.section === 'body' ? rows[hook.row.index] : undefined;
            if (row?.isTotal) {
                hook.cell.styles.fontStyle = 'bold';
                hook.cell.styles.fillColor = [235, 246, 238];
                hook.cell.styles.textColor = [0, 0, 0];
            }
            // Rows that carry an amountColor (Outstanding Statement adjustments) print their amount in it.
            const color = visibleFields[hook.column.index]?.sourceKey === 'amount' ? row?.amountColor : undefined;
            if (color) { hook.cell.styles.textColor = color; hook.cell.styles.fontStyle = 'bold'; }
        }
    });

    const finalY = (doc as any).lastAutoTable?.finalY || yOffset + 20;

    if (isOutstanding) {
        let y = finalY + 12;
        if (y > PAGE_BOTTOM) { doc.addPage(); y = PAGE_TOP; }
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(13);
        doc.setTextColor(...(data.totalColor ?? [0, 0, 0] as [number, number, number]));
        doc.text(`TOTAL OUTSTANDING: Rs. ${round2(totalAmt).toLocaleString('en-IN')}`, PAGE_RIGHT, y, { align: 'right' });
        drawStatementFooter(doc, branding, y + 16);
        return doc;
    }

    // ── Totals ──
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(...(data.totalColor ?? [0, 0, 0] as [number, number, number]));
    doc.text(`GRAND TOTAL: Rs. ${totalAmt.toLocaleString('en-IN')}`, 190, finalY + 14, { align: 'right' });

    // ── Bank Details ──
    if (branding.bankDetails) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(80, 80, 80);
        const bankLines = doc.splitTextToSize(`Bank Details:\n${branding.bankDetails}`, 90);
        doc.text(bankLines, 14, finalY + 14);
    }

    // ── Terms ──
    if (branding.terms) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(120, 120, 120);
        const termLines = doc.splitTextToSize(`Terms & Conditions:\n${branding.terms}`, 182);
        doc.text(termLines, 14, finalY + 30);
    }

    // ── Signatory ──
    if (branding.signatureName) {
        const sigY = Math.max(finalY + 50, 260);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(60, 60, 60);
        doc.text('Authorised Signatory', 190, sigY - 4, { align: 'right' });
        doc.setFont('helvetica', 'bold');
        doc.text(branding.signatureName, 190, sigY + 1, { align: 'right' });
        doc.line(134, sigY - 5, 190, sigY - 5);
    }

    return doc;
}

export function downloadInvoicePDF(
    template: InvoiceTemplate,
    branding: InvoiceTemplateBranding,
    data: InvoiceData,
    filename?: string
) {
    const doc = generateInvoicePDF(template, branding, data);
    const name = filename || `Invoice_${data.retailer?.name?.replace(/\s/g, '_') || 'receipt'}_${Date.now()}.pdf`;
    doc.save(name);
    return name;
}

// ── Thermal 80mm Print ────────────────────────────────────────
export function printThermalInvoice(
    template: InvoiceTemplate,
    branding: InvoiceTemplateBranding,
    data: InvoiceData
) {
    const { retailer, order, orders, isOutstanding } = data;
    const allOrders = orders || (order ? [order] : []);
    const visibleFields = template.fields.filter(f => f.show).sort((a, b) => a.order - b.order);
    const totalAmt = allOrders.reduce((s, o) => s + (Number(o.amount) || 0), 0);
    const invNo = data.invoiceNumber || `INV-${(order?.id || Date.now().toString()).substring(0, 6).toUpperCase()}`;

    const rows = allOrders.map(ord =>
        `<tr>${visibleFields.map(f => `<td style="padding:2px 4px;${f.bold ? 'font-weight:bold;' : ''}">${getFieldValue(f, ord)}</td>`).join('')}</tr>`
    ).join('');

    const win = window.open('', '_blank', 'width=340,height=700');
    if (!win) { alert('Pop-up blocked! Please allow pop-ups for this site.'); return; }

    win.document.write(`
<!DOCTYPE html>
<html>
<head>
  <title>Print Invoice</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Courier New', monospace; width: 80mm; max-width: 80mm; padding: 6px 8px; color: #000; background: #fff; font-size: 11px; }
    h2  { text-align: center; font-size: 14px; margin-bottom: 2px; }
    .sub { text-align: center; font-size: 9px; color: #444; margin-bottom: 4px; }
    .info { font-size: 10px; margin: 6px 0; border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 4px 0; }
    table { width: 100%; border-collapse: collapse; margin: 6px 0; font-size: 10px; }
    th { border-bottom: 1px solid #000; text-align: left; padding: 2px 4px; font-size: 9px; }
    .total { border-top: 2px solid #000; margin-top: 6px; padding-top: 6px; display: flex; justify-content: space-between; font-size: 13px; font-weight: bold; }
    .bank  { font-size: 8px; margin-top: 6px; color: #333; }
    .footer{ text-align: center; margin-top: 10px; font-size: 9px; border-top: 1px dashed #000; padding-top: 6px; }
    .sig   { margin-top: 16px; text-align: right; font-size: 9px; border-top: 1px solid #000; padding-top: 4px; display: inline-block; min-width: 100px; }
    @media print { body { width: 80mm; } button { display: none; } }
  </style>
</head>
<body>
  <h2>${branding.thermalHeader || branding.businessName}</h2>
  <div class="sub">${branding.address || ''}</div>
  ${branding.gstin ? `<div class="sub">GSTIN: ${branding.gstin}</div>` : ''}

  <div class="info">
    <div><b>${isOutstanding ? 'OUTSTANDING STATEMENT' : template.name}</b></div>
    <div>Inv No: ${invNo}</div>
    <div>Date: ${formatDate()}</div>
    <div>Bill To: <b>${retailer?.name || '—'}</b></div>
    ${retailer?.number ? `<div>Ph: ${retailer.number}</div>` : ''}
  </div>

  <table>
    <thead><tr>${visibleFields.map(f => `<th>${f.label}</th>`).join('')}</tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="total">
    <span>${isOutstanding ? 'OUTSTANDING' : 'TOTAL'}</span>
    <span>₹ ${totalAmt.toLocaleString('en-IN')}</span>
  </div>

  ${branding.bankDetails ? `<div class="bank">Bank: ${branding.bankDetails.replace(/\n/g, ' | ')}</div>` : ''}

  <div class="footer">
    ${branding.thermalFooter || '*** Thank You! Visit Again ***'}<br/>
    ${branding.businessName}
    ${branding.signatureName ? `<div class="sig">Auth. Sig: ${branding.signatureName}</div>` : ''}
  </div>

  <script>setTimeout(() => { window.print(); }, 600);</script>
</body>
</html>`);
    win.document.close();
}

// ── Supplier Payment Receipt ────────────────────────────────────
export interface SupplierPaymentData {
    paymentId?: string;
    amount: number;
    paymentDate?: string;
    paymentMethod?: string;
    accountDetails?: { accountName?: string; transactionRef?: string };
    bankDetails?: {
        holderName?: string;
        beneficiaryName?: string;
        payerAccountNumber?: string;
        beneficiaryAccountNumber?: string;
        ifscCode?: string;
        cbsTransactionId?: string;
        statusRemark?: string;
    };
    notes?: string;
    linkedInvoiceNumber?: string;
}

export interface SupplierLite {
    name?: string;
    address?: string;
    phone?: string;
    gstin?: string;
    outstandingBalance?: number;
}

export function generatePaymentReceiptPDF(
    branding: InvoiceTemplateBranding,
    payment: SupplierPaymentData,
    supplier: SupplierLite,
) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    // ── Header ──
    doc.setFontSize(22);
    doc.setTextColor(40, 167, 69);
    doc.text(branding.businessName || 'Business', 14, 20);

    doc.setFontSize(9);
    doc.setTextColor(100, 100, 100);
    doc.text(branding.address || '', 14, 27, { maxWidth: 110 });

    if (branding.gstin || branding.licenseNumbers) {
        const items = [branding.gstin && `GSTIN: ${branding.gstin}`, branding.licenseNumbers && `LIC: ${branding.licenseNumbers}`].filter(Boolean);
        doc.text(items.join('   '), 14, 34);
    }

    if (branding.logoUrl) {
        try { doc.addImage(branding.logoUrl, 'PNG', 160, 10, 36, 18); } catch { /* skip if invalid */ }
    }

    let y = 44;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(0, 0, 0);
    doc.text('PAYMENT RECEIPT', 14, y);
    doc.setFont('helvetica', 'normal');

    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    doc.text(`Receipt No: ${payment.paymentId || '-'}`, 14, y + 7);
    doc.text(`Date: ${payment.paymentDate ? formatDate(new Date(payment.paymentDate)) : formatDate()}`, 14, y + 12);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);
    doc.text('Paid To:', 125, y);
    doc.text(pdfSafe(supplier.name || '-'), 125, y + 6, { maxWidth: 70 });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    let sy = y + 11;
    if (supplier.phone) { doc.text(`Ph: ${supplier.phone}`, 125, sy); sy += 5; }
    if (supplier.address) { doc.text(pdfSafe(supplier.address), 125, sy, { maxWidth: 70 }); sy += 5; }
    if (supplier.gstin) { doc.text(`GSTIN: ${supplier.gstin}`, 125, sy); }

    y += 32;
    doc.setDrawColor(200, 200, 200);
    doc.line(14, y, 196, y);
    y += 10;

    // ── Amount ──
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.setTextColor(40, 167, 69);
    doc.text(`Amount Paid: Rs. ${Number(payment.amount || 0).toLocaleString('en-IN')}`, 14, y);
    y += 12;

    // ── Details table ──
    const accountDetails = payment.accountDetails;
    const rows: [string, string][] = [
        ['Payment Method', payment.paymentMethod || 'Cash'],
    ];
    if (accountDetails?.accountName) rows.push([payment.paymentMethod === 'Cheque' ? 'Bank Name' : 'Account / Bank', pdfSafe(accountDetails.accountName)]);
    if (accountDetails?.transactionRef) rows.push([payment.paymentMethod === 'Cheque' ? 'Cheque No.' : 'Transaction Ref (UTR)', pdfSafe(accountDetails.transactionRef)]);

    const bd = payment.bankDetails;
    if (bd?.holderName) rows.push(['Payer Account Holder', pdfSafe(bd.holderName)]);
    if (bd?.payerAccountNumber) rows.push(['Payer A/c Number', pdfSafe(bd.payerAccountNumber)]);
    if (bd?.beneficiaryName) rows.push(['Beneficiary Name', pdfSafe(bd.beneficiaryName)]);
    if (bd?.beneficiaryAccountNumber) rows.push(['Beneficiary A/c No.', pdfSafe(bd.beneficiaryAccountNumber)]);
    if (bd?.ifscCode) rows.push(['IFSC Code', pdfSafe(bd.ifscCode)]);
    if (bd?.cbsTransactionId) rows.push(['CBS Transaction ID', pdfSafe(bd.cbsTransactionId)]);
    if (bd?.statusRemark) rows.push(['Status / Remark', pdfSafe(bd.statusRemark)]);

    if (payment.linkedInvoiceNumber) rows.push(['Applied Against', pdfSafe(payment.linkedInvoiceNumber)]);
    if (payment.notes) rows.push(['Notes', pdfSafe(payment.notes)]);

    autoTable(doc, {
        startY: y,
        body: rows,
        theme: 'plain',
        styles: { fontSize: 10, cellPadding: 1.5 },
        columnStyles: { 0: { fontStyle: 'bold', cellWidth: 55, textColor: [80, 80, 80] }, 1: { textColor: [0, 0, 0] } },
        margin: { left: 14, right: 14 },
    });

    const finalY = (doc as any).lastAutoTable?.finalY || y + 20;

    if (typeof supplier.outstandingBalance === 'number') {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.setTextColor(0, 0, 0);
        doc.text(`Outstanding Balance After This Payment: Rs. ${supplier.outstandingBalance.toLocaleString('en-IN')}`, 14, finalY + 10);
    }

    if (branding.signatureName) {
        const sigY = Math.max(finalY + 40, 250);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(60, 60, 60);
        doc.text('Authorised Signatory', 190, sigY - 4, { align: 'right' });
        doc.setFont('helvetica', 'bold');
        doc.text(branding.signatureName, 190, sigY + 1, { align: 'right' });
        doc.line(134, sigY - 5, 190, sigY - 5);
    }

    return doc;
}

export function downloadPaymentReceiptPDF(
    branding: InvoiceTemplateBranding,
    payment: SupplierPaymentData,
    supplier: SupplierLite,
) {
    const doc = generatePaymentReceiptPDF(branding, payment, supplier);
    const name = `Receipt_${(supplier.name || 'supplier').replace(/\s/g, '_')}_${payment.paymentId || Date.now()}.pdf`;
    doc.save(name);
    return name;
}

// ── Supplier Account Statement ──────────────────────────────────
export interface StatementRow {
    date: any;
    particulars: string;
    debit: number;
    credit: number;
    balance: number;
}

export function generateSupplierStatementPDF(
    branding: InvoiceTemplateBranding,
    supplier: SupplierLite & { totalInvoiced?: number; totalPaid?: number; totalDebitNotes?: number },
    rows: StatementRow[],
    formatRowDate: (v: any) => string,
) {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    doc.setFontSize(22);
    doc.setTextColor(40, 167, 69);
    doc.text(branding.businessName || 'Business', 14, 20);

    doc.setFontSize(9);
    doc.setTextColor(100, 100, 100);
    doc.text(branding.address || '', 14, 27, { maxWidth: 110 });

    if (branding.gstin || branding.licenseNumbers) {
        const items = [branding.gstin && `GSTIN: ${branding.gstin}`, branding.licenseNumbers && `LIC: ${branding.licenseNumbers}`].filter(Boolean);
        doc.text(items.join('   '), 14, 34);
    }

    if (branding.logoUrl) {
        try { doc.addImage(branding.logoUrl, 'PNG', 160, 10, 36, 18); } catch { /* skip if invalid */ }
    }

    let y = 44;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(0, 0, 0);
    doc.text('STATEMENT OF ACCOUNT', 14, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    doc.text(`Party: ${pdfSafe(supplier.name || '-')}`, 14, y + 7);
    doc.text(`Generated: ${formatDate()}`, 14, y + 12);
    if (supplier.phone) doc.text(`Ph: ${supplier.phone}`, 14, y + 17);

    y += 26;

    autoTable(doc, {
        startY: y,
        head: [['Date', 'Particulars', 'Debit', 'Credit', 'Balance']],
        body: rows.map(r => [
            formatRowDate(r.date),
            pdfSafe(r.particulars),
            r.debit ? r.debit.toLocaleString('en-IN') : '',
            r.credit ? r.credit.toLocaleString('en-IN') : '',
            r.balance.toLocaleString('en-IN'),
        ]),
        theme: 'grid',
        headStyles: { fillColor: [40, 167, 69], fontStyle: 'bold' },
        margin: { left: 14, right: 14 },
        styles: { fontSize: 8 },
        columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right', fontStyle: 'bold' } },
    });

    const finalY = (doc as any).lastAutoTable?.finalY || y + 20;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(0, 0, 0);
    doc.text(`Total Invoiced: Rs. ${(supplier.totalInvoiced ?? 0).toLocaleString('en-IN')}`, 14, finalY + 10);
    doc.text(`Total Paid: Rs. ${(supplier.totalPaid ?? 0).toLocaleString('en-IN')}`, 14, finalY + 16);
    // Debit notes (purchase returns / supplier credit notes) get their own line only when there are any.
    const debitNotes = supplier.totalDebitNotes ?? 0;
    if (debitNotes > 0) doc.text(`Debit Notes: Rs. ${debitNotes.toLocaleString('en-IN')}`, 14, finalY + 22);
    const outstandingY = finalY + (debitNotes > 0 ? 28 : 22);
    doc.setTextColor(supplier.outstandingBalance && supplier.outstandingBalance > 0 ? 220 : 40, supplier.outstandingBalance && supplier.outstandingBalance > 0 ? 60 : 167, supplier.outstandingBalance && supplier.outstandingBalance > 0 ? 60 : 69);
    doc.text(`Outstanding Payable: Rs. ${(supplier.outstandingBalance ?? 0).toLocaleString('en-IN')}`, 14, outstandingY);

    return doc;
}

export function downloadSupplierStatementPDF(
    branding: InvoiceTemplateBranding,
    supplier: SupplierLite & { totalInvoiced?: number; totalPaid?: number; totalDebitNotes?: number },
    rows: StatementRow[],
    formatRowDate: (v: any) => string,
) {
    const doc = generateSupplierStatementPDF(branding, supplier, rows, formatRowDate);
    const name = `Statement_${(supplier.name || 'supplier').replace(/\s/g, '_')}_${Date.now()}.pdf`;
    doc.save(name);
    return name;
}

// ── Email Opener ──────────────────────────────────────────────
export function emailInvoice(
    template: InvoiceTemplate,
    branding: InvoiceTemplateBranding,
    data: InvoiceData
): string {
    const { retailer, order, orders, isOutstanding } = data;
    const allOrders = orders || (order ? [order] : []);
    const totalAmt = allOrders.reduce((s, o) => s + (Number(o.amount) || 0), 0);
    const invNo = data.invoiceNumber || `INV-${(order?.id || Date.now().toString()).substring(0, 6).toUpperCase()}`;

    const subject = encodeURIComponent(
        isOutstanding
            ? `Outstanding Statement from ${branding.businessName}`
            : `Invoice ${invNo} from ${branding.businessName}`
    );

    const lines = [
        `Dear ${retailer?.name || 'Customer'},`,
        '',
        isOutstanding
            ? `Please find below your outstanding dues amounting to ₹ ${totalAmt.toLocaleString('en-IN')}.`
            : `Please find below the invoice details for your recent purchase.`,
        '',
        `Invoice No: ${invNo}`,
        `Date: ${formatDate()}`,
        '',
        ...allOrders.map(o => `• ${o.productName || '—'} — ${o.quantity} ${o.unit || ''} — ₹ ${Number(o.amount).toLocaleString('en-IN')}`),
        '',
        `Total: ₹ ${totalAmt.toLocaleString('en-IN')}`,
        '',
        branding.bankDetails ? `Payment Details:\n${branding.bankDetails}` : '',
        '',
        'Thank you for your business!',
        '',
        `Regards,`,
        branding.businessName,
        branding.signatureName || '',
    ].filter(l => l !== null);

    const body = encodeURIComponent(lines.join('\n'));
    const email = retailer?.email || '';

    // Also download PDF so user can attach
    downloadInvoicePDF(template, branding, data);

    window.open(`mailto:${email}?subject=${subject}&body=${body}`, '_blank');
    return email;
}
