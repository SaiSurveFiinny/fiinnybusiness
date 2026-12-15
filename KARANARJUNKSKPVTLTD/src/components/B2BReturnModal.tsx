import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, FileText, Loader2, Printer, RotateCcw, X } from 'lucide-react';
import { getDoc } from 'firebase/firestore';
import { useTranslation } from 'react-i18next';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { getTenantDoc } from '../utils/tenantPath';
import { logAudit } from '../utils/auditLog';
import {
    B2B_RETURN_REASONS, alreadyReturnedQty, b2bInvoiceBalance, b2bLineName, b2bLineUnitValue,
    b2bReturnBlocker, computeB2BReturn, returnableQty,
    type B2BInvoice, type B2BReturnRow,
} from '../utils/b2bSalesReturn';
import { submitB2BSalesReturn, type SubmitB2BReturnResult } from '../services/b2bSalesReturnService';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { openInvoicePrintWindow } from '../utils/printB2BInvoice';
import { renderB2BCreditNoteHtml } from '../utils/b2bCreditNoteHtml';

const fmtINR = (n: number) => `₹${(Number.isFinite(n) ? n : 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Sales Return (credit note) against a B2B GST invoice. Opened from Order
 * History for B2B rows only; POS bills keep using the /returns page.
 * Always re-reads the invoice so it works on the saved document, not on a
 * possibly stale list row.
 */
export default function B2BReturnModal({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
    const { tenantId, currentUser, userName, userRole } = useAuth();
    const { showToast } = useToast();
    const { t } = useTranslation();
    const L = (key: string): string => t(`pos_bill.${key}`) as string;

    const [invoice, setInvoice] = useState<B2BInvoice | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [rows, setRows] = useState<B2BReturnRow[]>([]);
    const [reason, setReason] = useState<string>(B2B_RETURN_REASONS[0]);
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [done, setDone] = useState<SubmitB2BReturnResult | null>(null);

    useEffect(() => {
        if (!tenantId) return;
        let alive = true;
        getDoc(getTenantDoc(db, tenantId, 'salesOrders', invoiceId))
            .then(snap => {
                if (!alive) return;
                if (!snap.exists()) { setLoadError('That invoice could not be found.'); return; }
                const inv = { id: snap.id, ...snap.data() } as B2BInvoice;
                const blocker = b2bReturnBlocker(inv);
                if (blocker) { setLoadError(blocker); return; }
                setInvoice(inv);
                setRows((inv.lineItems || []).map((_, lineIdx) => ({ lineIdx, returnQty: 0 })));
            })
            .catch(e => alive && setLoadError(`Could not load the invoice: ${e?.message || e}`));
        return () => { alive = false; };
    }, [tenantId, invoiceId]);

    const preview = useMemo(() => {
        if (!invoice || !rows.some(r => r.returnQty > 0)) return null;
        try { return { comp: computeB2BReturn(invoice, rows), error: null as string | null }; }
        catch (e) { return { comp: null, error: (e as Error).message }; }
    }, [invoice, rows]);
    const before = invoice ? b2bInvoiceBalance(invoice) : null;
    const after = invoice && preview?.comp ? b2bInvoiceBalance(invoice, preview.comp.returnTotal) : null;
    const creditCreated = before && after ? Math.max(0, after.excessCredit - before.excessCredit) : 0;

    function setReturnQty(lineIdx: number, raw: string) {
        if (!invoice) return;
        const max = returnableQty(invoice, lineIdx);
        const n = Number(raw);
        const clamped = Number.isFinite(n) ? Math.min(Math.max(0, n), max) : 0;
        setRows(prev => prev.map(r => (r.lineIdx === lineIdx ? { ...r, returnQty: clamped } : r)));
    }

    async function handleSubmit() {
        if (!tenantId || !invoice || submitting || !preview?.comp) return;
        setSubmitting(true);
        try {
            const res = await submitB2BSalesReturn({
                tenantId,
                invoiceId: invoice.id,
                expectedRetailerId: invoice.retailerId || '',
                rows,
                reason,
                notes,
                userId: currentUser?.uid || null,
                userName: userName || currentUser?.email || 'Unknown',
            });
            logAudit({
                db, tenantId, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown',
                module: 'B2B Invoice', action: 'Create', entityName: res.returnNumber, entityId: res.returnId,
                description: `B2B Sales Return ${res.returnNumber} · ${fmtINR(res.returnTotal)} against ${invoice.orderNumber || invoice.id} (${invoice.retailerName || ''})`,
                after: { returnTotal: res.returnTotal, originalOrderId: invoice.id, retailerId: invoice.retailerId },
            });
            showToast(`B2B Sales Return saved · ${res.returnNumber} · ${fmtINR(res.returnTotal)}`, 'success');
            setDone(res);
        } catch (e) {
            showToast((e as Error)?.message || 'Could not process the return. Please try again.', 'error');
        } finally {
            setSubmitting(false);
        }
    }

    async function printCreditNote() {
        if (!tenantId || !invoice || !done) return;
        const branding = await fetchInvoiceBranding(tenantId).catch(() => null);
        const c = done.computation;
        openInvoicePrintWindow(renderB2BCreditNoteHtml({
            returnNumber: done.returnNumber,
            returnDate: new Date().toISOString().split('T')[0],
            originalOrderNumber: invoice.orderNumber,
            originalInvoiceDate: invoice.invoiceDate,
            originalInvoiceTotal: before?.invoiceTotal,
            customerName: invoice.retailerName,
            buyerGstin: invoice.buyerGstin,
            buyerAddress: invoice.buyerAddress,
            phoneNumber: invoice.buyerContact,
            reason,
            notes,
            taxableReturn: c.taxable, cgstReturn: c.cgst, sgstReturn: c.sgst, totalTaxReturn: c.totalTax,
            roundOff: c.roundOff, returnTotal: done.returnTotal, lineItems: c.lines,
        }, branding));
    }

    const th: React.CSSProperties = { padding: '0.5rem' };
    const box = (label: string, value: string, color?: string) => (
        <div>
            <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>{label}</div>
            <div style={{ fontWeight: 700, color }}>{value}</div>
        </div>
    );

    return createPortal(
        <div style={{ position: 'fixed', inset: 0, background: 'hsla(220,30%,4%,0.72)', backdropFilter: 'blur(4px)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '2rem 1rem', overflowY: 'auto' }}
            onClick={() => !submitting && onClose()}>
            <div className="glass-panel" style={{ maxWidth: '1100px', width: '100%', padding: '1.5rem', borderRadius: '16px' }} onClick={e => e.stopPropagation()}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '1rem' }}>
                    <div>
                        <h2 style={{ margin: 0, fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <RotateCcw size={20} /> {t('b2bReturn.title')}
                        </h2>
                        {invoice && (
                            <p style={{ margin: '0.25rem 0 0', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                                {t('b2bReturn.against_invoice')} <strong>{invoice.orderNumber}</strong> · {t('b2bReturn.retailer')}: <strong>{invoice.retailerName || '—'}</strong>{invoice.buyerGstin ? ` · GSTIN ${invoice.buyerGstin}` : ''}
                            </p>
                        )}
                    </div>
                    <button onClick={() => !submitting && onClose()} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)' }}><X size={22} /></button>
                </div>

                {loadError ? (
                    <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--danger, #ef4444)' }}>{loadError}</div>
                ) : !invoice || !before ? (
                    <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                        <Loader2 size={32} className="spin" style={{ margin: '0 auto 0.75rem', opacity: 0.6 }} />
                        <p>{t('b2bReturn.loading')}</p>
                    </div>
                ) : done ? (
                    <div style={{ padding: '1.5rem', textAlign: 'center' }}>
                        <CheckCircle2 size={52} style={{ color: '#10b981', margin: '0 auto 0.75rem' }} />
                        <h3 style={{ margin: '0 0 0.4rem' }}>{t('b2bReturn.processed')}</h3>
                        <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
                            {t('returns.credit_note')}: <strong>{done.returnNumber}</strong> · {fmtINR(done.returnTotal)}
                        </p>
                        <p style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem' }}>
                            {t('b2bReturn.outstanding_after')}: {fmtINR(done.balanceAfter.outstanding)}
                        </p>
                        <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'center', flexWrap: 'wrap', marginTop: '1rem' }}>
                            <button onClick={printCreditNote} className="btn" style={{ background: 'var(--primary)', color: '#fff', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.65rem 1.4rem', borderRadius: '8px', fontWeight: 700, border: 'none', cursor: 'pointer' }}>
                                <Printer size={17} /> {t('returns.print_credit_note')}
                            </button>
                            <button onClick={onClose} className="btn btn-secondary" style={{ padding: '0.65rem 1.4rem', borderRadius: '8px', fontWeight: 700, cursor: 'pointer' }}>
                                {t('b2bReturn.close')}
                            </button>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Invoice money position (live, from the saved invoice) */}
                        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '0.75rem', background: 'var(--surface-raised)', borderRadius: '10px', padding: '0.75rem 1rem', marginBottom: '1rem' }}>
                            {box(t('b2bReturn.invoice_total'), fmtINR(before.invoiceTotal))}
                            {box(t('b2bReturn.already_credited'), fmtINR(before.returned), '#f59e0b')}
                            {box(t('b2bReturn.paid'), fmtINR(before.paid), '#10b981')}
                            {box(t('b2bReturn.outstanding_now'), fmtINR(before.outstanding), '#ef4444')}
                            {box(t('b2bReturn.outstanding_after'), after ? fmtINR(after.outstanding) : '—', '#ef4444')}
                        </div>

                        <div style={{ overflowX: 'auto', marginBottom: '1rem' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                                <thead>
                                    <tr style={{ borderBottom: '2px solid var(--surface-border)', color: 'var(--text-secondary)', textAlign: 'left' }}>
                                        <th style={th}>#</th>
                                        <th style={th}>{L('item_description')}</th>
                                        <th style={th}>{t('b2bReturn.hsn')}</th>
                                        <th style={th}>{L('batch_no')}</th>
                                        <th style={{ ...th, textAlign: 'center' }}>{t('returns.orig_qty')}</th>
                                        <th style={{ ...th, textAlign: 'center' }}>{t('returns.already_returned')}</th>
                                        <th style={{ ...th, textAlign: 'center' }}>{t('returns.returnable')}</th>
                                        <th style={{ ...th, textAlign: 'center' }}>{t('returns.return_qty')}</th>
                                        <th style={{ ...th, textAlign: 'right' }}>{t('b2bReturn.unit_value')}</th>
                                        <th style={{ ...th, textAlign: 'center' }}>{L('gst_pct')}</th>
                                        <th style={{ ...th, textAlign: 'right' }}>{t('returns.return_amount')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(invoice.lineItems || []).map((li, idx) => {
                                        const returnable = returnableQty(invoice, idx);
                                        const rq = rows.find(r => r.lineIdx === idx)?.returnQty || 0;
                                        const unit = b2bLineUnitValue(li);
                                        return (
                                            <tr key={idx} style={{ borderBottom: '1px solid var(--surface-border)', opacity: returnable === 0 ? 0.5 : 1 }}>
                                                <td style={{ ...th, color: 'var(--text-tertiary)' }}>{idx + 1}</td>
                                                <td style={{ ...th, fontWeight: 600, color: 'var(--text-primary)' }}>{b2bLineName(li)}</td>
                                                <td style={{ ...th, color: 'var(--text-secondary)' }}>{li.hsnCode || '—'}</td>
                                                <td style={{ ...th, color: 'var(--text-secondary)' }}>{li.batchNo || '—'}</td>
                                                <td style={{ ...th, textAlign: 'center' }}>{Number(li.quantity) || 0}</td>
                                                <td style={{ ...th, textAlign: 'center', color: 'var(--text-tertiary)' }}>{alreadyReturnedQty(invoice, idx)}</td>
                                                <td style={{ ...th, textAlign: 'center', fontWeight: 700, color: returnable === 0 ? 'var(--text-tertiary)' : '#2E7D32' }}>{returnable}</td>
                                                <td style={{ ...th, textAlign: 'center' }}>
                                                    <input type="number" min={0} max={returnable} step="any"
                                                        value={rq || ''} disabled={returnable === 0}
                                                        onChange={e => setReturnQty(idx, e.target.value)}
                                                        onWheel={e => e.currentTarget.blur()} placeholder="0"
                                                        style={{ width: '72px', textAlign: 'center', border: '1px solid var(--surface-border)', borderRadius: '6px', padding: '0.3rem', background: 'var(--surface-raised)', color: 'var(--text-primary)' }} />
                                                </td>
                                                <td style={{ ...th, textAlign: 'right' }}>{fmtINR(Math.round(unit * 100) / 100)}</td>
                                                <td style={{ ...th, textAlign: 'center' }}>{Number(li.gstPct) || 0}%</td>
                                                <td style={{ ...th, textAlign: 'right', fontWeight: 700 }}>{rq ? fmtINR(Math.round(unit * rq * 100) / 100) : '—'}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem', marginBottom: '1rem' }}>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.3rem' }}>{t('returns.reason')}</label>
                                <select className="input-field" style={{ margin: 0 }} value={reason} onChange={e => setReason(e.target.value)}>
                                    {B2B_RETURN_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                                </select>
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.3rem' }}>{t('returns.notes')}</label>
                                <input className="input-field" style={{ margin: 0 }} value={notes} onChange={e => setNotes(e.target.value)} placeholder={t('returns.notes_ph')} />
                            </div>
                        </div>

                        <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)', marginBottom: '0.75rem' }}>
                            {t('b2bReturn.settlement_note')}
                            {creditCreated > 0 && (
                                <div style={{ marginTop: '0.35rem', color: '#f59e0b', fontWeight: 600 }}>
                                    {t('b2bReturn.account_credit', { amount: fmtINR(creditCreated), name: invoice.retailerName || '' })}
                                </div>
                            )}
                            {preview?.error && <div style={{ marginTop: '0.35rem', color: '#ef4444', fontWeight: 600 }}>{preview.error}</div>}
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', borderTop: '1px solid var(--surface-border)', paddingTop: '1rem' }}>
                            <div>
                                <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)' }}>{t('returns.return_total')}</div>
                                <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--primary-light)' }}>{fmtINR(preview?.comp?.returnTotal || 0)}</div>
                                {preview?.comp?.fullyReturned && <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>{t('b2bReturn.fully_returned')}</div>}
                            </div>
                            <button onClick={handleSubmit} disabled={submitting || !preview?.comp} className="btn"
                                style={{ background: '#1565C0', color: '#fff', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.8rem 1.8rem', borderRadius: '8px', fontWeight: 700, border: 'none', cursor: submitting || !preview?.comp ? 'not-allowed' : 'pointer', opacity: submitting || !preview?.comp ? 0.5 : 1 }}>
                                {submitting ? <Loader2 size={18} className="spin" /> : <FileText size={18} />} {t('b2bReturn.process')}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>,
        document.body,
    );
}
