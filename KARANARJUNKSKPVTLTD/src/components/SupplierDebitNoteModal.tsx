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
import { erpDateKey } from '../utils/dateRanges';
import { formatIsoDate } from '../utils/billFilters';
import {
    DEBIT_NOTE_REASONS, batchForLine, billDebitableValue, billLineFigures, billLineName, billNumber, billTotal, computeDebitNote,
    debitNoteBlocker, lineDebitableValue, lineDebitedSoFar, lineReturnableQty,
    type BillBatch, type DebitNoteKind, type DebitRow, type PurchaseBill,
} from '../utils/supplierDebitNote';
import { fetchBillBatches, submitSupplierDebitNote, type SubmitDebitNoteResult } from '../services/supplierDebitNoteService';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { openInvoicePrintWindow } from '../utils/printB2BInvoice';
import { renderSupplierDebitNoteHtml } from '../utils/supplierDebitNoteHtml';

const fmtINR = (n: number) => `₹${(Number.isFinite(n) ? n : 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmtQty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** A purchase bill offered in the picker (the supplier's saved bills, as the ledger page lists them). */
export interface DebitNoteBillOption {
    id: string;
    number: string;
    /** 'YYYY-MM-DD' or '' */
    date: string;
    amount: number;
}

interface Props {
    supplierId: string;
    supplierName: string;
    /** What we owe the supplier right now, as the ledger shows it. */
    outstandingBalance: number;
    bills: DebitNoteBillOption[];
    onClose: () => void;
    /** Called when the form closes after a save, so the ledger reloads once the user is done with it. */
    onSaved: () => void;
}

const NO_BATCHES: BillBatch[] = [];

const KINDS: { key: DebitNoteKind; labelKey: string }[] = [
    { key: 'goods', labelKey: 'kind_goods' },
    { key: 'value', labelKey: 'kind_value' },
];

/**
 * Debit Note to a supplier against one of their purchase bills: goods going
 * back (stock comes down) or a value-only debit (rate difference, short
 * supply…). Opened from the Debit Notes tab of the supplier's ledger. The bill
 * and its stock batches are re-read when it is picked, so the form works on
 * the saved documents.
 */
export default function SupplierDebitNoteModal({ supplierId, supplierName, outstandingBalance, bills, onClose, onSaved }: Props) {
    const { tenantId, currentUser, userName, userRole } = useAuth();
    const { showToast } = useToast();
    const { t } = useTranslation();
    const T = (key: string, options?: Record<string, unknown>) => t(`debitNote.${key}`, options) as string;

    const [billId, setBillId] = useState('');
    const [loaded, setLoaded] = useState<{ id: string; bill: PurchaseBill; batches: BillBatch[] } | { id: string; error: string }>();
    const [kind, setKind] = useState<DebitNoteKind>('goods');
    const [rows, setRows] = useState<DebitRow[]>([]);
    const [noteDate, setNoteDate] = useState(erpDateKey());
    const [reason, setReason] = useState<string>(DEBIT_NOTE_REASONS.goods[0]);
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [done, setDone] = useState<SubmitDebitNoteResult | null>(null);

    useEffect(() => {
        if (!tenantId || !billId) return;
        let alive = true;
        Promise.all([getDoc(getTenantDoc(db, tenantId, 'supplierInvoices', billId)), fetchBillBatches(tenantId, billId)])
            .then(([snap, batches]) => {
                if (!alive) return;
                if (!snap.exists()) { setLoaded({ id: billId, error: T('bill_not_found') }); return; }
                const bill = { id: snap.id, ...snap.data() } as PurchaseBill;
                const blocker = debitNoteBlocker(bill);
                if (blocker) { setLoaded({ id: billId, error: blocker }); return; }
                setLoaded({ id: billId, bill, batches });
                setRows((bill.lines || []).map((_, lineIdx) => ({ lineIdx })));
            })
            .catch(e => alive && setLoaded({ id: billId, error: `${T('bill_load_failed')} ${e?.message || e}` }));
        return () => { alive = false; };
        // T only reads the current language; the bill is loaded once per pick.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tenantId, billId]);

    const current = loaded && loaded.id === billId ? loaded : undefined;
    const bill = current && 'bill' in current ? current.bill : null;
    const batches = current && 'batches' in current ? current.batches : NO_BATCHES;
    const loadError = current && 'error' in current ? current.error : null;

    const entered = (r: DebitRow) => (kind === 'goods' ? r.qty : r.amount) || 0;
    const preview = useMemo(() => {
        if (!bill || !rows.some(r => ((kind === 'goods' ? r.qty : r.amount) || 0) > 0)) return null;
        try { return { comp: computeDebitNote(bill, kind, rows, batches), error: null as string | null }; }
        catch (e) { return { comp: null, error: (e as Error).message }; }
    }, [bill, batches, kind, rows]);

    function changeKind(next: DebitNoteKind) {
        setKind(next);
        setReason(DEBIT_NOTE_REASONS[next][0]);
        setRows(prev => prev.map(r => ({ lineIdx: r.lineIdx })));
    }

    /** Units of the line that can go back now: not yet returned, and still in its stock batch. */
    function maxQty(lineIdx: number): number {
        if (!bill) return 0;
        const li = bill.lines?.[lineIdx];
        const batch = li ? batchForLine(li, batches) : undefined;
        return batch ? Math.max(0, Math.min(lineReturnableQty(bill, lineIdx), Number(batch.quantity) || 0)) : 0;
    }

    function setEntry(lineIdx: number, raw: string) {
        if (!bill) return;
        const n = Number(raw);
        const max = kind === 'goods' ? maxQty(lineIdx) : lineDebitableValue(bill, lineIdx);
        const value = Number.isFinite(n) ? Math.min(Math.max(0, n), max) : 0;
        setRows(prev => prev.map(r => (r.lineIdx === lineIdx ? (kind === 'goods' ? { lineIdx, qty: value } : { lineIdx, amount: value }) : r)));
    }

    async function handleSubmit() {
        if (!tenantId || !bill || submitting || !preview?.comp) return;
        setSubmitting(true);
        try {
            const res = await submitSupplierDebitNote({
                tenantId, invoiceId: bill.id, expectedSupplierId: supplierId, kind, rows, noteDate, reason, notes,
                userId: currentUser?.uid || null, userName: userName || currentUser?.email || 'Unknown',
            });
            const total = res.note.totalAmount || 0;
            logAudit({
                db, tenantId, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown',
                module: 'Supplier Ledger', action: 'Create', entityName: res.note.noteNumber || '', entityId: res.note.id,
                description: `Debit Note ${res.note.noteNumber} (${kind === 'goods' ? 'goods returned' : 'value only'}) · ${fmtINR(total)} to ${supplierName} against bill ${billNumber(bill)} · ${reason}`,
                after: { totalAmount: total, purchaseInvoiceId: bill.id, supplierId, noteKind: kind },
            });
            showToast(T('saved_toast', { number: res.note.noteNumber, amount: fmtINR(total) }), 'success');
            setDone(res);
        } catch (e) {
            showToast((e as Error)?.message || T('save_failed'), 'error');
        } finally {
            setSubmitting(false);
        }
    }

    async function printNote() {
        if (!tenantId || !done) return;
        const branding = await fetchInvoiceBranding(tenantId).catch(() => null);
        openInvoicePrintWindow(renderSupplierDebitNoteHtml(done.note, branding));
    }

    const box = (label: string, value: string, tone?: string) => (
        <div>
            <div className="docm-box-label">{label}</div>
            <div className="docm-box-value" data-tone={tone}>{value}</div>
        </div>
    );
    // The ledger reload redraws the page (and this form with it), so it waits until the form is closed.
    const close = () => {
        if (submitting) return;
        if (done) onSaved();
        onClose();
    };
    const goods = kind === 'goods';

    return createPortal(
        <div className="docm-backdrop" onClick={close}>
            <div className="glass-panel docm-panel" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={T('title')}>
                <div className="docm-head">
                    <div>
                        <h2 className="docm-title"><FileMinus size={20} /> {T('title')}</h2>
                        <p className="docm-sub">{T('to_supplier')} <strong>{supplierName}</strong></p>
                    </div>
                    <button type="button" className="docm-close" onClick={close} aria-label={T('close')}><X size={22} /></button>
                </div>

                {done ? (
                    <div className="docm-done">
                        <CheckCircle2 size={52} className="docm-done-icon" />
                        <h3 className="docm-done-title">{T('saved')}</h3>
                        <p className="docm-sub">{T('debit_note')}: <strong>{done.note.noteNumber}</strong> · {fmtINR(done.note.totalAmount || 0)}</p>
                        <p className="docm-hint">{T(done.note.noteKind === 'goods' ? 'saved_goods' : 'saved_value')}</p>
                        <div className="docm-actions">
                            <button type="button" onClick={printNote} className="btn docm-btn docm-btn--primary"><Printer size={17} /> {T('print')}</button>
                            <button type="button" onClick={close} className="btn btn-secondary docm-btn">{T('close')}</button>
                        </div>
                    </div>
                ) : (
                    <>
                        <div className="docm-grid">
                            <div>
                                <label className="docm-label" htmlFor="dn-bill">{T('bill')}</label>
                                <select id="dn-bill" className="input-field" value={billId} onChange={e => setBillId(e.target.value)}>
                                    <option value="">{T(bills.length ? 'bill_choose' : 'bill_none')}</option>
                                    {bills.map(b => (
                                        <option key={b.id} value={b.id}>{b.number}{b.date ? ` · ${formatIsoDate(b.date)}` : ''} · {fmtINR(b.amount)}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="docm-label" htmlFor="dn-date">{T('date')}</label>
                                <input id="dn-date" type="date" className="input-field" value={noteDate} max={erpDateKey()} onChange={e => setNoteDate(e.target.value)} />
                            </div>
                            <div>
                                <span className="docm-label">{T('kind')}</span>
                                <div className="sr-seg" role="group" aria-label={T('kind')}>
                                    {KINDS.map(k => (
                                        <button key={k.key} type="button" className="sr-seg-btn" aria-pressed={kind === k.key} onClick={() => changeKind(k.key)}>{T(k.labelKey)}</button>
                                    ))}
                                </div>
                            </div>
                        </div>

                        {!billId ? (
                            <div className="docm-state">{T('pick_bill')}</div>
                        ) : loadError ? (
                            <div className="docm-state" data-tone="error">{loadError}</div>
                        ) : !bill ? (
                            <div className="docm-state">
                                <Loader2 size={32} className="gstreg-spin docm-state-icon" />
                                <p>{T('loading')}</p>
                            </div>
                        ) : (
                            <>
                                <div className="docm-boxes">
                                    {box(T('bill_total'), fmtINR(billTotal(bill)))}
                                    {box(T('already_debited'), fmtINR(Number(bill.debitNoteTotal) || 0), 'amber')}
                                    {box(T('left_on_bill'), fmtINR(billDebitableValue(bill)))}
                                    {box(T('balance_now'), fmtINR(outstandingBalance), 'red')}
                                    {box(T('balance_after'), preview?.comp ? fmtINR(outstandingBalance - preview.comp.totalAmount) : '—', 'red')}
                                </div>

                                <div className="docm-scroll">
                                    <table className="docm-table">
                                        <thead>
                                            <tr>
                                                <th>#</th>
                                                <th>{T('col_item')}</th>
                                                <th>{T('col_batch')}</th>
                                                <th className="docm-center">{T('col_gst')}</th>
                                                {goods ? (
                                                    <>
                                                        <th className="docm-center">{T('col_billed_qty')}</th>
                                                        <th className="docm-center">{T('col_returned')}</th>
                                                        <th className="docm-center">{T('col_in_stock')}</th>
                                                        <th className="docm-num">{T('col_rate')}</th>
                                                        <th className="docm-num">{T('col_return_qty')}</th>
                                                    </>
                                                ) : (
                                                    <>
                                                        <th className="docm-num">{T('col_billed_value')}</th>
                                                        <th className="docm-num">{T('col_debited')}</th>
                                                        <th className="docm-num">{T('col_can_debit')}</th>
                                                        <th className="docm-num">{T('col_debit')}</th>
                                                    </>
                                                )}
                                                <th className="docm-num">{T('col_amount')}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {(bill.lines || []).map((li, idx) => {
                                                const f = billLineFigures(li);
                                                const batch = batchForLine(li, batches);
                                                const max = goods ? maxQty(idx) : lineDebitableValue(bill, idx);
                                                const row = rows.find(r => r.lineIdx === idx);
                                                const value = row ? entered(row) : 0;
                                                const line = preview?.comp?.lines.find(l => l.lineIdx === idx);
                                                return (
                                                    <tr key={idx} data-dim={max === 0 ? 'true' : undefined}>
                                                        <td className="docm-muted">{idx + 1}</td>
                                                        <td className="docm-item">{billLineName(li)}</td>
                                                        <td className="docm-muted">{li.batchNumber || '—'}</td>
                                                        <td className="docm-center">{f.gstPct}%</td>
                                                        {goods ? (
                                                            <>
                                                                <td className="docm-center">{fmtQty(f.qty)}</td>
                                                                <td className="docm-center docm-muted">{fmtQty(f.qty - lineReturnableQty(bill, idx))}</td>
                                                                <td className="docm-center docm-strong">{batch ? fmtQty(Number(batch.quantity) || 0) : T('no_batch')}</td>
                                                                <td className="docm-num">{fmtINR(f.rate)}</td>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <td className="docm-num">{fmtINR(f.total)}</td>
                                                                <td className="docm-num docm-muted">{fmtINR(lineDebitedSoFar(bill, idx))}</td>
                                                                <td className="docm-num docm-strong">{fmtINR(max)}</td>
                                                            </>
                                                        )}
                                                        <td className="docm-num">
                                                            <input type="number" min={0} max={max} step="any" className="docm-input"
                                                                value={value || ''} disabled={max === 0}
                                                                onChange={e => setEntry(idx, e.target.value)}
                                                                onWheel={e => e.currentTarget.blur()} placeholder="0"
                                                                aria-label={`${T(goods ? 'col_return_qty' : 'col_debit')}: ${billLineName(li)}`} />
                                                        </td>
                                                        <td className="docm-num docm-strong">{line ? fmtINR(line.amount) : '—'}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>

                                <div className="docm-grid">
                                    <div>
                                        <label className="docm-label" htmlFor="dn-reason">{T('reason')}</label>
                                        <select id="dn-reason" className="input-field" value={reason} onChange={e => setReason(e.target.value)}>
                                            {DEBIT_NOTE_REASONS[kind].map(r => <option key={r} value={r}>{r}</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="docm-label" htmlFor="dn-notes">{T('notes')}</label>
                                        <input id="dn-notes" className="input-field" value={notes} onChange={e => setNotes(e.target.value)} placeholder={T('notes_ph')} />
                                    </div>
                                </div>

                                <div className="docm-hint">
                                    {T(goods ? 'hint_goods' : 'hint_value')}
                                    {preview?.error && <div className="docm-error">{preview.error}</div>}
                                </div>

                                <div className="docm-foot">
                                    <div>
                                        <div className="docm-total-label">{T('total')}</div>
                                        <div className="docm-total">{fmtINR(preview?.comp?.totalAmount || 0)}</div>
                                        {preview?.comp && (
                                            <div className="docm-total-sub">{T('total_split', { taxable: fmtINR(preview.comp.taxableAmount), tax: fmtINR(preview.comp.gstAmount) })}</div>
                                        )}
                                    </div>
                                    <button type="button" onClick={handleSubmit} disabled={submitting || !preview?.comp || !noteDate} className="docm-submit">
                                        {submitting ? <Loader2 size={18} className="gstreg-spin" /> : <FileText size={18} />} {T('save')}
                                    </button>
                                </div>
                            </>
                        )}
                    </>
                )}
            </div>
        </div>,
        document.body,
    );
}
