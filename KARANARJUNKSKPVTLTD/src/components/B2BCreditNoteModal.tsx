import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, FileMinus, FileText, Loader2, Printer, X } from 'lucide-react';
import { getDoc } from 'firebase/firestore';
import { useTranslation } from 'react-i18next';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { getTenantDoc } from '../utils/tenantPath';
import { logAudit } from '../utils/auditLog';
import { b2bInvoiceBalance, b2bLineName } from '../utils/b2bSalesReturn';
import {
    VALUE_CREDIT_NOTE_KIND, VALUE_CREDIT_REASONS, computeValueCredit, lineBilledValue, lineCreditableValue, lineCreditedSoFar,
    spreadPercent, valueCreditBlocker, type CreditableInvoice, type ValueCreditRow,
} from '../utils/b2bValueCreditNote';
import { submitB2BValueCreditNote, type SubmitValueCreditResult } from '../services/b2bValueCreditNoteService';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { openInvoicePrintWindow } from '../utils/printB2BInvoice';
import { renderB2BCreditNoteHtml } from '../utils/b2bCreditNoteHtml';

const fmtINR = (n: number) => `₹${(Number.isFinite(n) ? n : 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * Credit Note without a goods return, against a B2B GST invoice (rate
 * difference, discount or scheme, price correction…). Opened from Order
 * History beside the B2B "Return" button; goods coming back still go through
 * that button (B2BReturnModal). Always re-reads the invoice, so it works on
 * the saved document and not on a possibly stale list row.
 */
export default function B2BCreditNoteModal({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
    const { tenantId, currentUser, userName, userRole } = useAuth();
    const { showToast } = useToast();
    const { t } = useTranslation();
    const T = (key: string, options?: Record<string, unknown>) => t(`creditNote.${key}`, options) as string;

    const [invoice, setInvoice] = useState<CreditableInvoice | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [rows, setRows] = useState<ValueCreditRow[]>([]);
    const [percent, setPercent] = useState('');
    const [reason, setReason] = useState<string>(VALUE_CREDIT_REASONS[0]);
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [done, setDone] = useState<SubmitValueCreditResult | null>(null);

    useEffect(() => {
        if (!tenantId) return;
        let alive = true;
        getDoc(getTenantDoc(db, tenantId, 'salesOrders', invoiceId))
            .then(snap => {
                if (!alive) return;
                if (!snap.exists()) { setLoadError(T('not_found')); return; }
                const inv = { id: snap.id, ...snap.data() } as CreditableInvoice;
                const blocker = valueCreditBlocker(inv);
                if (blocker) { setLoadError(blocker); return; }
                setInvoice(inv);
                setRows((inv.lineItems || []).map((_, lineIdx) => ({ lineIdx, amount: 0 })));
            })
            .catch(e => alive && setLoadError(`${T('load_failed')} ${e?.message || e}`));
        return () => { alive = false; };
        // T only reads the current language; the invoice is loaded once per open.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tenantId, invoiceId]);

    const preview = useMemo(() => {
        if (!invoice || !rows.some(r => r.amount > 0)) return null;
        try { return { comp: computeValueCredit(invoice, rows), error: null as string | null }; }
        catch (e) { return { comp: null, error: (e as Error).message }; }
    }, [invoice, rows]);
    const before = invoice ? b2bInvoiceBalance(invoice) : null;
    const after = invoice && preview?.comp ? b2bInvoiceBalance(invoice, preview.comp.returnTotal) : null;
    const creditCreated = before && after ? Math.max(0, after.excessCredit - before.excessCredit) : 0;

    function setAmount(lineIdx: number, raw: string) {
        if (!invoice) return;
        const max = lineCreditableValue(invoice, lineIdx);
        const n = Number(raw);
        const clamped = Number.isFinite(n) ? Math.min(Math.max(0, n), max) : 0;
        setRows(prev => prev.map(r => (r.lineIdx === lineIdx ? { ...r, amount: clamped } : r)));
    }

    function applyPercent() {
        if (!invoice) return;
        setRows(spreadPercent(invoice, Number(percent)));
    }

    async function handleSubmit() {
        if (!tenantId || !invoice || submitting || !preview?.comp) return;
        setSubmitting(true);
        try {
            const res = await submitB2BValueCreditNote({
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
                description: `Credit Note ${res.returnNumber} (no goods return) · ${fmtINR(res.returnTotal)} against ${invoice.orderNumber || invoice.id} (${invoice.retailerName || ''}) · ${reason}`,
                after: { returnTotal: res.returnTotal, originalOrderId: invoice.id, retailerId: invoice.retailerId, noteKind: VALUE_CREDIT_NOTE_KIND },
            });
            showToast(T('saved_toast', { number: res.returnNumber, amount: fmtINR(res.returnTotal) }), 'success');
            setDone(res);
        } catch (e) {
            showToast((e as Error)?.message || T('save_failed'), 'error');
        } finally {
            setSubmitting(false);
        }
    }

    async function printCreditNote() {
        if (!tenantId || !invoice || !done) return;
        const branding = await fetchInvoiceBranding(tenantId).catch(() => null);
        const c = done.computation;
        openInvoicePrintWindow(renderB2BCreditNoteHtml({
            noteKind: VALUE_CREDIT_NOTE_KIND,
            returnNumber: done.returnNumber,
            returnDate: done.returnDate,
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
            roundOff: 0, returnTotal: done.returnTotal, lineItems: c.lines,
        }, branding));
    }

    const box = (label: string, value: string, tone?: string) => (
        <div>
            <div className="docm-box-label">{label}</div>
            <div className="docm-box-value" data-tone={tone}>{value}</div>
        </div>
    );
    const close = () => { if (!submitting) onClose(); };

    return createPortal(
        <div className="docm-backdrop" onClick={close}>
            <div className="glass-panel docm-panel" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={T('title')}>
                <div className="docm-head">
                    <div>
                        <h2 className="docm-title"><FileMinus size={20} /> {T('title')}</h2>
                        {invoice && (
                            <p className="docm-sub">
                                {T('against_invoice')} <strong>{invoice.orderNumber}</strong> · {T('retailer')}: <strong>{invoice.retailerName || '—'}</strong>{invoice.buyerGstin ? ` · GSTIN ${invoice.buyerGstin}` : ''}
                            </p>
                        )}
                    </div>
                    <button type="button" className="docm-close" onClick={close} aria-label={T('close')}><X size={22} /></button>
                </div>

                {loadError ? (
                    <div className="docm-state" data-tone="error">{loadError}</div>
                ) : !invoice || !before ? (
                    <div className="docm-state">
                        <Loader2 size={32} className="gstreg-spin docm-state-icon" />
                        <p>{T('loading')}</p>
                    </div>
                ) : done ? (
                    <div className="docm-done">
                        <CheckCircle2 size={52} className="docm-done-icon" />
                        <h3 className="docm-done-title">{T('saved')}</h3>
                        <p className="docm-sub">{T('credit_note')}: <strong>{done.returnNumber}</strong> · {fmtINR(done.returnTotal)}</p>
                        <p className="docm-hint">{T('outstanding_after')}: {fmtINR(done.balanceAfter.outstanding)}</p>
                        <div className="docm-actions">
                            <button type="button" onClick={printCreditNote} className="btn docm-btn docm-btn--primary">
                                <Printer size={17} /> {T('print')}
                            </button>
                            <button type="button" onClick={onClose} className="btn btn-secondary docm-btn">{T('close')}</button>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Invoice money position (live, from the saved invoice) */}
                        <div className="docm-boxes">
                            {box(T('invoice_total'), fmtINR(before.invoiceTotal))}
                            {box(T('already_credited'), fmtINR(before.returned), 'amber')}
                            {box(T('paid'), fmtINR(before.paid), 'green')}
                            {box(T('outstanding_now'), fmtINR(before.outstanding), 'red')}
                            {box(T('outstanding_after'), after ? fmtINR(after.outstanding) : '—', 'red')}
                        </div>

                        <div className="docm-spread">
                            <label htmlFor="cn-percent">{T('percent_label')}</label>
                            <input id="cn-percent" type="number" min={0} max={100} step="any" className="docm-input" value={percent}
                                onChange={e => setPercent(e.target.value)} onWheel={e => e.currentTarget.blur()} placeholder="0" />
                            <span>%</span>
                            <button type="button" className="btn btn-secondary docm-btn docm-btn--small" onClick={applyPercent} disabled={!(Number(percent) > 0)}>
                                {T('percent_apply')}
                            </button>
                        </div>

                        <div className="docm-scroll">
                            <table className="docm-table">
                                <thead>
                                    <tr>
                                        <th>#</th>
                                        <th>{T('col_item')}</th>
                                        <th>{T('col_hsn')}</th>
                                        <th className="docm-center">{T('col_qty')}</th>
                                        <th className="docm-center">{T('col_gst')}</th>
                                        <th className="docm-num">{T('col_billed')}</th>
                                        <th className="docm-num">{T('col_credited')}</th>
                                        <th className="docm-num">{T('col_can_credit')}</th>
                                        <th className="docm-num">{T('col_credit')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(invoice.lineItems || []).map((li, idx) => {
                                        const canCredit = lineCreditableValue(invoice, idx);
                                        const amount = rows.find(r => r.lineIdx === idx)?.amount || 0;
                                        return (
                                            <tr key={idx} data-dim={canCredit === 0 ? 'true' : undefined}>
                                                <td className="docm-muted">{idx + 1}</td>
                                                <td className="docm-item">{b2bLineName(li)}</td>
                                                <td className="docm-muted">{li.hsnCode || '—'}</td>
                                                <td className="docm-center">{Number(li.quantity) || 0} {li.per || ''}</td>
                                                <td className="docm-center">{Number(li.gstPct) || 0}%</td>
                                                <td className="docm-num">{fmtINR(lineBilledValue(li))}</td>
                                                <td className="docm-num docm-muted">{fmtINR(lineCreditedSoFar(invoice, idx))}</td>
                                                <td className="docm-num docm-strong">{fmtINR(canCredit)}</td>
                                                <td className="docm-num">
                                                    <input type="number" min={0} max={canCredit} step="any" className="docm-input"
                                                        value={amount || ''} disabled={canCredit === 0}
                                                        onChange={e => setAmount(idx, e.target.value)}
                                                        onWheel={e => e.currentTarget.blur()} placeholder="0"
                                                        aria-label={`${T('col_credit')}: ${b2bLineName(li)}`} />
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        <div className="docm-grid">
                            <div>
                                <label className="docm-label" htmlFor="cn-reason">{T('reason')}</label>
                                <select id="cn-reason" className="input-field" value={reason} onChange={e => setReason(e.target.value)}>
                                    {VALUE_CREDIT_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className="docm-label" htmlFor="cn-notes">{T('notes')}</label>
                                <input id="cn-notes" className="input-field" value={notes} onChange={e => setNotes(e.target.value)} placeholder={T('notes_ph')} />
                            </div>
                        </div>

                        <div className="docm-hint">
                            {T('settlement_note')}
                            {creditCreated > 0 && <div className="docm-warn">{T('account_credit', { amount: fmtINR(creditCreated), name: invoice.retailerName || '' })}</div>}
                            {preview?.error && <div className="docm-error">{preview.error}</div>}
                        </div>

                        <div className="docm-foot">
                            <div>
                                <div className="docm-total-label">{T('total')}</div>
                                <div className="docm-total">{fmtINR(preview?.comp?.returnTotal || 0)}</div>
                                {preview?.comp && (
                                    <div className="docm-total-sub">
                                        {T('total_split', { taxable: fmtINR(preview.comp.taxable), tax: fmtINR(preview.comp.totalTax) })}
                                    </div>
                                )}
                            </div>
                            <button type="button" onClick={handleSubmit} disabled={submitting || !preview?.comp} className="docm-submit">
                                {submitting ? <Loader2 size={18} className="gstreg-spin" /> : <FileText size={18} />} {T('save')}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>,
        document.body,
    );
}
