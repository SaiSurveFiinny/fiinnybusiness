import { Printer, FileText, Mail, Loader2, AlertTriangle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { printThermalInvoice, downloadInvoicePDF, emailInvoice } from '../utils/invoiceEngine';
import { buildOutstandingStatement, formatOrderDate, type RetailerSalesOrder } from '../utils/retailerFinancials';
import type { InvoiceTemplate, InvoiceField } from '../types/invoiceTemplate';

export type LoadState = 'loading' | 'ready' | 'error';

interface Props {
    retailer: any;
    /** The page's live (real-time) salesOrders and payments for this retailer. */
    salesOrders: RetailerSalesOrder[];
    payments: { amount?: number | string }[];
    ordersState: LoadState;
    paymentsState: LoadState;
    /** Old single-item orders still marked Unpaid. Listed separately; not in the B2B totals. */
    legacyUnpaid: { count: number; amount: number };
    onClose?: () => void;
}

const money = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const field = (order: number, id: string, label: string, isCurrency = false): InvoiceField =>
    ({ id, label, sourceKey: id, show: true, bold: false, order, isCurrency });

// Order-wise columns. The shared invoice engine totals the `amount` column, so
// that column carries each order's outstanding.
const STATEMENT_FIELDS: InvoiceField[] = [
    field(1, 'productName', 'Order No'),
    field(2, 'orderDate', 'Date'),
    field(3, 'orderAmount', 'Order Amt', true),
    field(4, 'paidAmount', 'Paid', true),
    field(5, 'amount', 'Outstanding', true),
    field(6, 'paymentStatus', 'Status'),
];

const statementTemplate = (compact: boolean): InvoiceTemplate => ({
    templateId: 'distributor_retailer',
    name: 'Outstanding Statement',
    description: 'Order-wise outstanding dues',
    // The 80mm thermal roll has no room for the date and status columns.
    fields: compact ? STATEMENT_FIELDS.filter(f => f.id !== 'orderDate' && f.id !== 'paymentStatus') : STATEMENT_FIELDS,
});

/**
 * What a summary line means, which decides its colour: .os-line[data-tone] on
 * screen (index.css) and the same colours, as printed on white, in the PDF.
 */
type Tone = 'credit' | 'payment' | 'neutral';
const PDF_COLORS: Record<Tone | 'owed' | 'cleared', [number, number, number] | undefined> = {
    credit: [3, 105, 161],
    payment: [4, 120, 87],
    neutral: undefined,
    owed: [220, 38, 38],
    cleared: [4, 120, 87],
};

export default function OutstandingInvoice({ retailer, salesOrders, payments, ordersState, paymentsState, legacyUnpaid, onClose }: Props) {
    const { tenantId } = useAuth();
    const { showToast } = useToast();

    const statement = buildOutstandingStatement(salesOrders, payments);
    const { rows, orderOutstanding, accountOutstanding } = statement;
    // Without the payment history the account balance is unknown, so don't reconcile against it.
    const paymentsKnown = paymentsState === 'ready';
    const netOutstanding = paymentsKnown ? accountOutstanding : orderOutstanding;

    // Account-level lines between "Due on N orders" and the account balance.
    // Each is a separate item (they never overlap): Due + Σ amount = Total Sales − Total Paid.
    const adjustments: { key: string; label: string; detail?: string; amount: number; tone: Tone }[] = [];
    if (paymentsKnown) {
        if (statement.returnCredit !== 0) {
            adjustments.push({
                key: 'returns',
                label: 'Less: excess credit from sales returns',
                detail: statement.returnCreditRows.map(r => `${r.orderNumber} ${money(r.amount)}`).join(' · '),
                amount: -statement.returnCredit,
                tone: 'credit',
            });
        }
        if (statement.overpaidCredit !== 0) {
            adjustments.push({ key: 'overpaid', label: 'Less: paid beyond the order value on orders', amount: -statement.overpaidCredit, tone: 'credit' });
        }
        if (statement.unappliedPayments !== 0) {
            adjustments.push({
                key: 'unapplied',
                label: statement.unappliedPayments > 0
                    ? 'Less: payments received but not applied to any order'
                    : 'Add: amount shown as paid on orders with no payment entry',
                amount: -statement.unappliedPayments,
                tone: statement.unappliedPayments > 0 ? 'payment' : 'neutral',
            });
        }
        if (statement.otherAdjustment !== 0) {
            adjustments.push({ key: 'rounding', label: 'Rounding adjustment', amount: statement.otherAdjustment, tone: 'neutral' });
        }
    }
    // Credit left on the account after every due is covered: kept on the
    // account, never a refund (B2B returns and payments record no refunds).
    const creditBalance = paymentsKnown ? statement.creditBalance : 0;
    const CREDIT_LABEL = 'Credit balance held on account (not refunded)';
    const signed = (n: number) => `${n < 0 ? '−' : '+'}${money(Math.abs(n))}`;

    const getEngineData = () => {
        const orders: any[] = rows.map(r => ({
            productName: r.orderNumber,
            orderDate: formatOrderDate(r.date),
            orderAmount: r.total,
            paidAmount: r.paid,
            amount: r.outstanding,
            paymentStatus: r.status,
            // Used by the email body, which lists "name — quantity unit — amount".
            quantity: `${formatOrderDate(r.date)}, billed ${money(r.total)}, paid ${money(r.paid)}`,
            unit: '',
        }));
        // Keeps the printed total equal to TOTAL OUTSTANDING on screen: the same
        // account-level lines, then any credit balance brought back to ₹0.
        for (const a of adjustments) {
            // "Rs." as in the PDF's amount columns: its built-in font has no ₹, and one ₹ garbles the whole label.
            const detail = a.detail?.replace(/₹/g, 'Rs. ').replace(/ · /g, ', ');
            orders.push({ productName: detail ? `${a.label} (${detail})` : a.label, amount: a.amount, amountColor: PDF_COLORS[a.tone], quantity: '', unit: '' });
        }
        if (creditBalance > 0) {
            orders.push({ productName: CREDIT_LABEL, amount: creditBalance, amountColor: PDF_COLORS.credit, quantity: '', unit: '' });
        }
        const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        return { orders, orderCount: rows.length, retailer, isOutstanding: true, invoiceNumber: `STMT-${today}`, totalColor: PDF_COLORS[netOutstanding > 0 ? 'owed' : 'cleared'] };
    };

    const handleThermal = async () => {
        if (!tenantId) return;
        try {
            const brd = await fetchInvoiceBranding(tenantId);
            printThermalInvoice(statementTemplate(true), brd, getEngineData());
        } catch { showToast('Print failed.', 'error'); }
    };

    const handlePDF = async () => {
        if (!tenantId) return;
        try {
            const brd = await fetchInvoiceBranding(tenantId);
            downloadInvoicePDF(statementTemplate(false), brd, getEngineData(), `Outstanding_${String(retailer?.name || 'retailer').replace(/\s+/g, '_')}.pdf`);
            showToast('Outstanding statement PDF downloaded.', 'success');
        } catch { showToast('PDF generation failed.', 'error'); }
    };

    const handleEmail = async () => {
        if (!tenantId) return;
        try {
            const brd = await fetchInvoiceBranding(tenantId);
            const email = emailInvoice(statementTemplate(false), brd, getEngineData());
            showToast(email ? `Email opened for ${email}` : 'PDF downloaded. Please attach and send manually.', 'info');
        } catch { showToast('Email failed.', 'error'); }
    };

    const header = (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.5rem' }}>
            <div>
                <h2 style={{ fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
                    <AlertTriangle size={22} color="var(--secondary)" /> Outstanding Statement
                </h2>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                    All unpaid orders for <strong>{retailer?.name}</strong>
                </p>
            </div>
            {onClose && <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)', fontSize: '1.5rem' }}>×</button>}
        </div>
    );

    if (ordersState === 'loading' || paymentsState === 'loading') {
        return (
            <div style={{ padding: '1.5rem' }}>
                {header}
                <div style={{ padding: '2rem', textAlign: 'center' }}>
                    <Loader2 className="animate-spin" style={{ margin: '0 auto 0.5rem' }} />
                    Loading unpaid orders...
                </div>
            </div>
        );
    }

    if (ordersState === 'error') {
        return (
            <div style={{ padding: '1.5rem' }}>
                {header}
                <div role="alert" style={{ textAlign: 'center', padding: '2rem', color: 'var(--danger)' }}>
                    Couldn't load this partner's sales orders, so dues can't be shown. Check your connection and access, then reload the page.
                </div>
            </div>
        );
    }

    const notice = { padding: '0.75rem 1rem', borderRadius: '10px', fontSize: '0.82rem', marginBottom: '1rem', background: 'hsla(45,93%,47%,0.1)', border: '1px solid hsla(45,93%,47%,0.35)', color: 'var(--text-primary)' };
    const notices = (
        <>
            {!paymentsKnown && (
                <div role="alert" style={notice}>
                    Payment history couldn't be loaded. Amounts below come from each order only; the account balance can't be confirmed.
                </div>
            )}
            {legacyUnpaid.count > 0 && (
                <div style={notice}>
                    {legacyUnpaid.count} legacy single-item order{legacyUnpaid.count !== 1 ? 's' : ''} worth {money(legacyUnpaid.amount)} {legacyUnpaid.count !== 1 ? 'are' : 'is'} marked Unpaid and not included in this statement.
                </div>
            )}
        </>
    );

    if (rows.length === 0) {
        const cleared = paymentsKnown && accountOutstanding === 0 && legacyUnpaid.count === 0;
        return (
            <div style={{ padding: '1.5rem' }}>
                {header}
                {notices}
                <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-tertiary)' }}>
                    {cleared ? (
                        <>
                            <p>🎉 No unpaid orders! All dues are cleared.</p>
                            {creditBalance > 0 && (
                                <p style={{ marginTop: '0.5rem', color: 'var(--text-secondary)' }}>
                                    <strong style={{ color: '#38bdf8' }}>{money(creditBalance)}</strong> is held as credit on this account
                                    {adjustments.length > 0 && <> ({adjustments.filter(a => a.amount < 0).map(a => `${a.label.replace(/^Less: /, '')} ${money(-a.amount)}`).join(', ')})</>}.
                                    {' '}No refund has been recorded.
                                </p>
                            )}
                        </>
                    ) : paymentsKnown && accountOutstanding > 0 ? (
                        <p>No sales order is marked unpaid, but the account balance shows <strong style={{ color: 'var(--danger)' }}>{money(accountOutstanding)}</strong> outstanding. Check this partner's payment entries.</p>
                    ) : (
                        <p>No unpaid sales orders found.</p>
                    )}
                </div>
            </div>
        );
    }

    const cell = { padding: '0.65rem 0.5rem', verticalAlign: 'top' as const };
    const numCell = { ...cell, textAlign: 'right' as const, whiteSpace: 'nowrap' as const };
    const sub = { fontSize: '0.72rem', marginTop: '0.15rem' };

    return (
        <div style={{ padding: '1.5rem' }}>
            {header}
            {notices}
            {/* Date sits under the order number and status under the due amount, so the dues stay visible on a phone. */}
            <div style={{ overflowX: 'auto', marginBottom: '1.5rem' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead style={{ background: 'var(--surface-raised)' }}>
                        <tr>
                            {['Order / Date', 'Order Amount', 'Paid', 'Outstanding'].map((h, i) => (
                                <th key={h} style={{ ...(i === 0 ? { ...cell, textAlign: 'left' } : { ...cell, textAlign: 'right' }), borderBottom: '1px solid var(--surface-border)' }}>{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map(r => (
                            <tr key={r.id} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                <td style={cell}>
                                    <div style={{ fontWeight: 600 }}>{r.orderNumber}</div>
                                    <div style={{ ...sub, color: 'var(--text-tertiary)' }}>{formatOrderDate(r.date)}</div>
                                </td>
                                <td style={numCell}>{money(r.total)}</td>
                                <td style={numCell}>{money(r.paid)}</td>
                                <td style={numCell}>
                                    <div style={{ color: 'var(--danger)', fontWeight: 700 }}>{money(r.outstanding)}</div>
                                    <div style={{ ...sub, color: r.status === 'Partial' ? '#f59e0b' : 'var(--danger)', fontWeight: 600 }}>{r.status}</div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {/* Summary: styled by meaning, see .os-summary in index.css */}
            <div className="os-summary">
                {adjustments.length > 0 && (
                    <div className="os-lines">
                        <div className="os-line" data-tone="due">
                            <span>Due on {rows.length} order{rows.length !== 1 ? 's' : ''}</span>
                            <span className="os-amount">{money(orderOutstanding)}</span>
                        </div>
                        {adjustments.map(a => (
                            <div key={a.key} className="os-line" data-tone={a.tone}>
                                <span>
                                    {a.label}
                                    {a.detail && <span className="os-line-detail">{a.detail}</span>}
                                </span>
                                <span className="os-amount">{signed(a.amount)}</span>
                            </div>
                        ))}
                        {creditBalance > 0 && (
                            <div className="os-line os-line--balance" data-tone="credit">
                                <span>{CREDIT_LABEL}</span>
                                <span className="os-amount">{money(creditBalance)}</span>
                            </div>
                        )}
                    </div>
                )}
                <div className="os-total" data-cleared={netOutstanding <= 0}>
                    <div className="os-total-row">
                        <span className="os-total-label">TOTAL OUTSTANDING</span>
                        <span className="os-total-amount">{money(netOutstanding)}</span>
                    </div>
                    {creditBalance > 0 && (
                        <div className="os-total-note">
                            The retailer is in credit by {money(creditBalance)}. It stays on the account and reduces what is owed on future orders. No refund has been recorded.
                        </div>
                    )}
                </div>
            </div>

            {/* Action Buttons */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' }}>
                <button className="btn btn-secondary" onClick={handleThermal} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
                    <Printer size={18} /> Print Receipt
                </button>
                <button className="btn btn-secondary" onClick={handlePDF} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
                    <FileText size={18} /> Download PDF
                </button>
                <button className="btn btn-secondary" onClick={handleEmail} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
                    <Mail size={18} /> Send Email
                </button>
            </div>
        </div>
    );
}
