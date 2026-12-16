/**
 * Retailer detail page (Worklist → retailer) → "Sales Returns" tab.
 *
 * Read-only view of the B2B Sales Returns (credit notes) booked against this
 * retailer's B2B GST invoices and their effect on each invoice. It creates,
 * edits and recalculates nothing: the figures come from utils/retailerSalesReturns
 * (which reuses b2bInvoiceBalance from the B2B return flow), and the printouts
 * reuse the existing B2B invoice and credit-note print paths.
 *
 * Credit-note documents (`returns`, channel 'b2b') are readable by admin and
 * analyst only (firestore.rules). Other roles that can open this page still see
 * every returned invoice, its money position and returned quantities, built from
 * the return linkage on the invoice itself.
 */
import { Fragment, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { onSnapshot, query, where } from 'firebase/firestore';
import { AlertTriangle, ChevronDown, ChevronRight, Info, Loader2, Printer, RotateCcw } from 'lucide-react';
import { db } from '../firebase';
import { getTenantCollection } from '../utils/tenantPath';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { openInvoicePrintWindow, printB2BInvoice } from '../utils/printB2BInvoice';
import { renderB2BCreditNoteHtml } from '../utils/b2bCreditNoteHtml';
import { formatOrderDate } from '../utils/retailerFinancials';
import type { B2BInvoice } from '../utils/b2bSalesReturn';
import type { InvoiceTemplateBranding } from '../types/invoiceTemplate';
import type { LoadState } from './OutstandingInvoice';
import {
    buildRetailerSalesReturns,
    type RetailerCreditNote, type ReturnedInvoiceRow, type ReturnIssue,
} from '../utils/retailerSalesReturns';

type CreditNoteStatus = 'loading' | 'ready' | 'denied' | 'error';

interface Props {
    tenantId: string;
    retailerId: string;
    /** Every salesOrder of the retailer, as loaded by the page. */
    salesOrders: B2BInvoice[];
    /** The same orders after the page's shared period filter (by invoice date). */
    visibleSalesOrders: B2BInvoice[];
    periodActive: boolean;
    ordersState: LoadState;
}

const fmtINR = (n: number) => `₹${(Number.isFinite(n) ? n : 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmtDate = (iso?: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : formatOrderDate(d);
};
const fmtQty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

const TH: CSSProperties = { padding: '0.6rem 0.75rem', fontWeight: 600, whiteSpace: 'nowrap' };
const TD: CSSProperties = { padding: '0.7rem 0.75rem', whiteSpace: 'nowrap' };
const SUB_TH: CSSProperties = { padding: '0.4rem 0.6rem', fontWeight: 600, whiteSpace: 'nowrap' };
const SUB_TD: CSSProperties = { padding: '0.4rem 0.6rem', whiteSpace: 'nowrap' };
const SECTION_LABEL: CSSProperties = { fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.05em', color: 'var(--text-tertiary)', textTransform: 'uppercase', marginBottom: '0.5rem' };

export default function RetailerSalesReturnsTab({ tenantId, retailerId, salesOrders, visibleSalesOrders, periodActive, ordersState }: Props) {
    const { t } = useTranslation();

    // Credit notes for this retailer, live. Keyed by retailer so a previous
    // retailer's notes are never shown while the next one loads.
    const [cnLoad, setCnLoad] = useState<{ key: string; status: CreditNoteStatus; notes: RetailerCreditNote[] }>({ key: '', status: 'loading', notes: [] });
    const loadKey = `${tenantId}/${retailerId}`;
    useEffect(() => {
        const key = `${tenantId}/${retailerId}`;
        const unsub = onSnapshot(
            query(getTenantCollection(db, tenantId, 'returns'), where('retailerId', '==', retailerId), where('channel', '==', 'b2b')),
            (snap) => setCnLoad({ key, status: 'ready', notes: snap.docs.map(d => ({ id: d.id, ...d.data() }) as RetailerCreditNote) }),
            (err) => {
                const denied = (err as { code?: string }).code === 'permission-denied';
                if (!denied) console.error('Credit notes listener error:', err);
                setCnLoad({ key, status: denied ? 'denied' : 'error', notes: [] });
            },
        );
        return () => unsub();
    }, [tenantId, retailerId]);
    const cnStatus: CreditNoteStatus = cnLoad.key === loadKey ? cnLoad.status : 'loading';

    // Branding for credit-note printouts, fetched once the notes are readable so
    // Print opens its window straight from the click (no popup blocking).
    const [branding, setBranding] = useState<Partial<InvoiceTemplateBranding> | null>(null);
    useEffect(() => {
        if (cnStatus !== 'ready') return;
        let alive = true;
        fetchInvoiceBranding(tenantId).then(b => { if (alive) setBranding(b); }).catch(() => {});
        return () => { alive = false; };
    }, [tenantId, cnStatus]);

    const visibleIds = useMemo(() => new Set(visibleSalesOrders.map(o => o.id)), [visibleSalesOrders]);
    const view = useMemo(() => buildRetailerSalesReturns(
        salesOrders,
        cnStatus === 'ready' ? cnLoad.notes : null,
        { retailerId, include: o => visibleIds.has(o.id) },
    ), [salesOrders, cnStatus, cnLoad.notes, retailerId, visibleIds]);

    const [expanded, setExpanded] = useState<string | null>(null);
    const toggle = (invId: string) => setExpanded(prev => (prev === invId ? null : invId));

    if (ordersState === 'loading' || (cnStatus === 'loading' && view.rows.length > 0)) {
        return (
            <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                <Loader2 size={32} className="spin" style={{ margin: '0 auto 0.75rem', display: 'block', opacity: 0.6 }} />
                <p style={{ margin: 0 }}>{t('salesReturns.loading')}</p>
            </div>
        );
    }
    if (ordersState === 'error') {
        return (
            <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--danger)' }}>
                <AlertTriangle size={32} style={{ margin: '0 auto 0.75rem', display: 'block' }} />
                <p style={{ margin: 0 }}>{t('retailerReturns.load_error')}</p>
            </div>
        );
    }

    const { rows, summary, unlinkedCreditNotes } = view;
    const chip = (label: string, value: string, tone?: 'amber' | 'green' | 'red' | 'blue') => {
        const tones = {
            amber: { bg: 'rgba(245,158,11,0.08)', border: 'rgba(245,158,11,0.25)', color: '#f59e0b' },
            green: { bg: 'rgba(16,185,129,0.08)', border: 'rgba(16,185,129,0.2)', color: '#10b981' },
            red: { bg: 'rgba(239,68,68,0.07)', border: 'rgba(239,68,68,0.15)', color: '#ef4444' },
            blue: { bg: 'rgba(56,189,248,0.08)', border: 'rgba(56,189,248,0.25)', color: '#38bdf8' },
        };
        const c = tone ? tones[tone] : null;
        return (
            <div style={{ background: c?.bg ?? 'var(--surface-raised)', border: `1px solid ${c?.border ?? 'transparent'}`, borderRadius: '10px', padding: '0.5rem 1rem', fontSize: '0.82rem' }}>
                <span style={{ color: 'var(--text-tertiary)' }}>{label}: </span>
                <span style={{ fontWeight: 700, color: c?.color ?? 'var(--text-primary)' }}>{value}</span>
            </div>
        );
    };

    return (
        <div className="animate-fade-in">
            <div style={{ marginBottom: '1rem' }}>
                <h3 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <RotateCcw size={18} color="var(--primary-light)" /> {t('salesReturns.title')}
                </h3>
                <p style={{ margin: '0.3rem 0 0', fontSize: '0.82rem', color: 'var(--text-tertiary)' }}>
                    {t('retailerReturns.subtitle')}{periodActive ? ` ${t('retailerReturns.period_note')}` : ''}
                </p>
            </div>

            {(cnStatus === 'denied' || cnStatus === 'error') && rows.length > 0 && (
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', marginBottom: '1rem', padding: '0.65rem 0.9rem', borderRadius: '10px', background: 'rgba(56,189,248,0.07)', border: '1px solid rgba(56,189,248,0.25)', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    <Info size={15} color="#38bdf8" style={{ flexShrink: 0, marginTop: '0.1rem' }} />
                    <span>{cnStatus === 'denied' ? t('retailerReturns.cn_restricted') : t('retailerReturns.cn_error')}</span>
                </div>
            )}

            {rows.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                    <RotateCcw size={40} color="var(--surface-border)" style={{ margin: '0 auto 1rem', display: 'block' }} />
                    <p style={{ margin: 0 }}>{periodActive ? t('retailerReturns.empty_period') : t('retailerReturns.empty')}</p>
                    <p style={{ margin: '0.5rem 0 0', fontSize: '0.85rem', color: 'var(--text-tertiary)' }}>{t('retailerReturns.empty_hint')}</p>
                </div>
            ) : (
                <>
                    {/* Retailer-level totals over the invoices listed below */}
                    <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
                        {chip(t('retailerReturns.returned_invoices'), String(summary.invoices))}
                        {chip(t('retailerReturns.credit_notes'), String(summary.creditNotes))}
                        {chip(t('retailerReturns.original_value'), fmtINR(summary.invoiceTotal))}
                        {chip(t('retailerReturns.total_returned'), fmtINR(summary.returned), 'amber')}
                        {chip(t('retailerReturns.net_value'), fmtINR(summary.netTotal))}
                        {chip(t('b2bReturn.paid'), fmtINR(summary.paid), 'green')}
                        {chip(t('retailerReturns.outstanding'), fmtINR(summary.outstanding), 'red')}
                        {chip(t('retailerReturns.excess_credit'), fmtINR(summary.excessCredit), 'blue')}
                    </div>
                    <p style={{ margin: '0 0 1.25rem', fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>
                        {t('retailerReturns.excess_note')}
                    </p>

                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                            <thead>
                                <tr style={{ borderBottom: '2px solid var(--surface-border)', color: 'var(--text-tertiary)', textAlign: 'left' }}>
                                    <th style={{ ...TH, width: '2rem' }} />
                                    <th style={TH}>{t('retailerReturns.invoice')}</th>
                                    <th style={TH}>{t('retailerReturns.credit_notes')}</th>
                                    <th style={{ ...TH, textAlign: 'right' }}>{t('retailerReturns.invoice_amount')}</th>
                                    <th style={{ ...TH, textAlign: 'right' }}>{t('salesReturns.returned_amount')}</th>
                                    <th style={{ ...TH, textAlign: 'right' }}>{t('salesReturns.net_invoice')}</th>
                                    <th style={{ ...TH, textAlign: 'right' }}>{t('b2bReturn.paid')}</th>
                                    <th style={{ ...TH, textAlign: 'right' }}>{t('retailerReturns.outstanding')}</th>
                                    <th style={{ ...TH, textAlign: 'right' }}>{t('retailerReturns.excess_credit')}</th>
                                    <th style={TH}>{t('salesReturns.status')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map(row => {
                                    const isOpen = expanded === row.invoice.id;
                                    const b = row.balance;
                                    const full = row.returnedProducts.length > 0
                                        && (row.invoice.lineItems || []).every((li, idx) => (Number(row.invoice.returnedQty?.[String(idx)]) || 0) >= (Number(li.quantity) || 0));
                                    const cnNumbers = row.creditNotes.map(cn => cn.returnNumber || cn.id).join(', ');
                                    return (
                                        <Fragment key={row.invoice.id}>
                                            <tr
                                                onClick={() => toggle(row.invoice.id)}
                                                style={{ borderBottom: isOpen ? 'none' : '1px solid var(--surface-border)', cursor: 'pointer', background: isOpen ? 'var(--surface-raised)' : 'transparent', transition: 'background 0.12s' }}
                                            >
                                                <td style={{ ...TD, color: 'var(--text-tertiary)' }}>{isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</td>
                                                <td style={TD}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontWeight: 700, color: 'var(--primary-light)' }}>
                                                        {row.invoiceNumber}
                                                        {row.issues.length > 0 && <AlertTriangle size={13} color="#f59e0b" aria-label={t('retailerReturns.check_needed')} />}
                                                    </div>
                                                    <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>{fmtDate(row.invoiceDate)}</div>
                                                </td>
                                                <td style={{ ...TD, color: 'var(--text-secondary)' }}>
                                                    <div style={{ fontWeight: 600 }}>{row.creditNoteCount > 0 ? row.creditNoteCount : '—'}</div>
                                                    {cnNumbers && <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis' }} title={cnNumbers}>{cnNumbers}</div>}
                                                </td>
                                                <td style={{ ...TD, textAlign: 'right', fontWeight: 600 }}>{fmtINR(b.invoiceTotal)}</td>
                                                <td style={{ ...TD, textAlign: 'right', fontWeight: 700, color: '#f59e0b' }}>{fmtINR(b.returned)}</td>
                                                <td style={{ ...TD, textAlign: 'right', fontWeight: 700 }}>{fmtINR(b.netTotal)}</td>
                                                <td style={{ ...TD, textAlign: 'right', color: b.paid > 0 ? '#10b981' : 'var(--text-tertiary)' }}>{b.paid > 0 ? fmtINR(b.paid) : '—'}</td>
                                                <td style={{ ...TD, textAlign: 'right', fontWeight: 700, color: b.outstanding > 0 ? '#ef4444' : 'var(--text-tertiary)' }}>{b.outstanding > 0 ? fmtINR(b.outstanding) : '—'}</td>
                                                <td style={{ ...TD, textAlign: 'right', fontWeight: 700, color: b.excessCredit > 0 ? '#38bdf8' : 'var(--text-tertiary)' }}>{b.excessCredit > 0 ? fmtINR(b.excessCredit) : '—'}</td>
                                                <td style={TD}>
                                                    <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '0.15rem 0.5rem', borderRadius: '99px', background: full ? 'rgba(239,68,68,0.12)' : 'rgba(245,158,11,0.15)', color: full ? '#ef4444' : '#f59e0b' }}>
                                                        {full ? t('retailerReturns.full_return') : t('retailerReturns.partial_return')}
                                                    </span>
                                                </td>
                                            </tr>
                                            {isOpen && (
                                                <tr style={{ borderBottom: '1px solid var(--surface-border)', background: 'var(--surface-raised)' }}>
                                                    <td colSpan={10} style={{ padding: '0.5rem 1rem 1.25rem' }}>
                                                        <ReturnedInvoiceDetail
                                                            row={row}
                                                            cnStatus={cnStatus}
                                                            onPrintInvoice={() => { printB2BInvoice(row.invoice.id, tenantId).catch(console.error); }}
                                                            onPrintCreditNote={cn => openInvoicePrintWindow(renderB2BCreditNoteHtml(cn, branding))}
                                                        />
                                                    </td>
                                                </tr>
                                            )}
                                        </Fragment>
                                    );
                                })}
                            </tbody>
                            <tfoot>
                                <tr style={{ borderTop: '2px solid var(--surface-border)', fontWeight: 800 }}>
                                    <td style={TD} />
                                    <td style={TD}>{t('retailerReturns.total')}</td>
                                    <td style={{ ...TD, color: 'var(--text-secondary)' }}>{summary.creditNotes}</td>
                                    <td style={{ ...TD, textAlign: 'right' }}>{fmtINR(summary.invoiceTotal)}</td>
                                    <td style={{ ...TD, textAlign: 'right', color: '#f59e0b' }}>{fmtINR(summary.returned)}</td>
                                    <td style={{ ...TD, textAlign: 'right' }}>{fmtINR(summary.netTotal)}</td>
                                    <td style={{ ...TD, textAlign: 'right', color: '#10b981' }}>{fmtINR(summary.paid)}</td>
                                    <td style={{ ...TD, textAlign: 'right', color: '#ef4444' }}>{fmtINR(summary.outstanding)}</td>
                                    <td style={{ ...TD, textAlign: 'right', color: '#38bdf8' }}>{fmtINR(summary.excessCredit)}</td>
                                    <td style={TD} />
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </>
            )}

            {unlinkedCreditNotes.length > 0 && (
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', marginTop: '1rem', padding: '0.65rem 0.9rem', borderRadius: '10px', background: 'rgba(245,158,11,0.07)', border: '1px solid rgba(245,158,11,0.25)', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    <AlertTriangle size={15} color="#f59e0b" style={{ flexShrink: 0, marginTop: '0.1rem' }} />
                    <span>
                        {t('retailerReturns.unlinked', { count: unlinkedCreditNotes.length })}{' '}
                        <strong>{unlinkedCreditNotes.map(cn => `${cn.returnNumber || cn.id}${cn.originalOrderNumber ? ` (${cn.originalOrderNumber})` : ''}`).join(', ')}</strong>
                    </span>
                </div>
            )}
        </div>
    );
}

function ReturnedInvoiceDetail({ row, cnStatus, onPrintInvoice, onPrintCreditNote }: {
    row: ReturnedInvoiceRow;
    cnStatus: CreditNoteStatus;
    onPrintInvoice: () => void;
    onPrintCreditNote: (cn: RetailerCreditNote) => void;
}) {
    const { t } = useTranslation();
    const b = row.balance;
    const issueText = (i: ReturnIssue) => i.kind === 'total_mismatch'
        ? t('retailerReturns.issue_mismatch', { cn: fmtINR(i.creditNoteTotal), invoice: fmtINR(i.invoiceReturnTotal) })
        : t('retailerReturns.issue_missing', { count: i.count });

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {/* Invoice money position after returns */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem 1.25rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                <span>{t('b2bReturn.invoice_total')}: <strong style={{ color: 'var(--text-primary)' }}>{fmtINR(b.invoiceTotal)}</strong></span>
                <span>− {t('salesReturns.returned_amount')}: <strong style={{ color: '#f59e0b' }}>{fmtINR(b.returned)}</strong></span>
                <span>= {t('salesReturns.net_invoice')}: <strong style={{ color: 'var(--text-primary)' }}>{fmtINR(b.netTotal)}</strong></span>
                <span>{t('b2bReturn.paid')}: <strong style={{ color: '#10b981' }}>{fmtINR(b.paid)}</strong></span>
                <span>{t('retailerReturns.outstanding')}: <strong style={{ color: b.outstanding > 0 ? '#ef4444' : 'var(--text-primary)' }}>{fmtINR(b.outstanding)}</strong></span>
                <span>{t('retailerReturns.excess_credit')}: <strong style={{ color: b.excessCredit > 0 ? '#38bdf8' : 'var(--text-primary)' }}>{fmtINR(b.excessCredit)}</strong></span>
                <span>{t('retailerReturns.refund_paid')}: <strong style={{ color: 'var(--text-primary)' }}>{t('retailerReturns.refund_not_recorded')}</strong></span>
                <button type="button" className="btn btn-secondary" onClick={onPrintInvoice}
                    style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.35rem 0.8rem', fontSize: '0.78rem' }}>
                    <Printer size={13} /> {t('salesReturns.view_invoice')}
                </button>
            </div>
            {b.excessCredit > 0 && (
                <div style={{ fontSize: '0.78rem', color: '#38bdf8' }}>{t('salesReturns.account_credit', { amount: fmtINR(b.excessCredit) })}</div>
            )}

            {row.issues.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', padding: '0.55rem 0.8rem', borderRadius: '8px', background: 'rgba(245,158,11,0.07)', border: '1px solid rgba(245,158,11,0.25)', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    {row.issues.map((i, k) => (
                        <span key={k} style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}><AlertTriangle size={13} color="#f59e0b" /> {issueText(i)}</span>
                    ))}
                </div>
            )}

            {/* Cumulative returned products (from the invoice's returnedQty) */}
            {row.returnedProducts.length > 0 && (
                <div>
                    <div style={SECTION_LABEL}>{t('retailerReturns.returned_products')}</div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                            <thead>
                                <tr style={{ borderBottom: '1px solid var(--surface-border)', color: 'var(--text-tertiary)', textAlign: 'left' }}>
                                    <th style={SUB_TH}>{t('retailerReturns.product')}</th>
                                    <th style={SUB_TH}>{t('retailerReturns.batch')}</th>
                                    <th style={{ ...SUB_TH, textAlign: 'right' }}>{t('retailerReturns.billed_qty')}</th>
                                    <th style={{ ...SUB_TH, textAlign: 'right' }}>{t('salesReturns.returned_qty')}</th>
                                    <th style={{ ...SUB_TH, textAlign: 'right' }}>{t('retailerReturns.kept_qty')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {row.returnedProducts.map(p => (
                                    <tr key={p.lineIdx} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                        <td style={{ ...SUB_TD, fontWeight: 600, color: 'var(--text-primary)' }}>{p.productName}</td>
                                        <td style={{ ...SUB_TD, color: 'var(--text-secondary)' }}>{p.batchNo || '—'}</td>
                                        <td style={{ ...SUB_TD, textAlign: 'right' }}>{fmtQty(p.billedQty)} {p.unit}</td>
                                        <td style={{ ...SUB_TD, textAlign: 'right', fontWeight: 700, color: '#f59e0b' }}>{fmtQty(p.returnedQty)} {p.unit}</td>
                                        <td style={{ ...SUB_TD, textAlign: 'right', color: 'var(--text-secondary)' }}>{fmtQty(Math.max(0, p.billedQty - p.returnedQty))} {p.unit}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Individual credit notes */}
            <div>
                <div style={SECTION_LABEL}>{t('retailerReturns.credit_notes')}</div>
                {cnStatus !== 'ready' ? (
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)' }}>
                        {cnStatus === 'denied' ? t('retailerReturns.cn_restricted_short') : t('retailerReturns.cn_error')}
                    </div>
                ) : row.creditNotes.length === 0 ? (
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)' }}>{t('retailerReturns.cn_none_found')}</div>
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                        {row.creditNotes.map(cn => (
                            <div key={cn.id} style={{ border: '1px solid var(--surface-border)', borderRadius: '10px', padding: '0.75rem 0.9rem', background: 'var(--surface-base)' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                                    <div>
                                        <div style={{ fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                            {t('salesReturns.credit_note')} {cn.returnNumber || cn.id}
                                            <span style={{ fontSize: '0.68rem', padding: '1px 8px', borderRadius: '99px', background: 'rgba(16,185,129,0.12)', color: '#10b981', fontWeight: 700 }}>{cn.status || 'completed'}</span>
                                            {cn.fullReturn && <span style={{ fontSize: '0.68rem', padding: '1px 8px', borderRadius: '99px', background: 'rgba(239,68,68,0.12)', color: '#ef4444', fontWeight: 700 }}>{t('retailerReturns.full_return')}</span>}
                                        </div>
                                        <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '0.15rem' }}>
                                            {fmtDate(cn.returnDate)}
                                            {cn.reason ? ` · ${cn.reason}` : ''}
                                            {cn.settlement === 'credit_to_account' ? ` · ${t('retailerReturns.settlement_account')}` : cn.settlement ? ` · ${cn.settlement}` : ''}
                                        </div>
                                    </div>
                                    <button type="button" className="btn btn-secondary" onClick={() => onPrintCreditNote(cn)}
                                        style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.35rem 0.8rem', fontSize: '0.78rem' }}>
                                        <Printer size={13} /> {t('salesReturns.print_credit_note')}
                                    </button>
                                </div>
                                <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                                        <thead>
                                            <tr style={{ borderBottom: '1px solid var(--surface-border)', color: 'var(--text-tertiary)', textAlign: 'left' }}>
                                                <th style={SUB_TH}>{t('retailerReturns.product')}</th>
                                                <th style={SUB_TH}>{t('retailerReturns.batch')}</th>
                                                <th style={{ ...SUB_TH, textAlign: 'right' }}>{t('salesReturns.returned_qty')}</th>
                                                <th style={{ ...SUB_TH, textAlign: 'right' }}>{t('b2bReturn.unit_value')}</th>
                                                <th style={{ ...SUB_TH, textAlign: 'right' }}>{t('salesReturns.amount')}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {(cn.lineItems || []).map((li, i) => (
                                                <tr key={i} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                                    <td style={{ ...SUB_TD, fontWeight: 600, color: 'var(--text-primary)' }}>{li.productName || '—'}</td>
                                                    <td style={{ ...SUB_TD, color: 'var(--text-secondary)' }}>{li.batchNo || '—'}</td>
                                                    <td style={{ ...SUB_TD, textAlign: 'right' }}>{fmtQty(Number(li.returnQty) || 0)} {li.unit || ''}</td>
                                                    <td style={{ ...SUB_TD, textAlign: 'right' }}>{fmtINR(Number(li.unitValue) || 0)}</td>
                                                    <td style={{ ...SUB_TD, textAlign: 'right', fontWeight: 700 }}>{fmtINR(Number(li.amount) || 0)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                        <tfoot>
                                            <tr style={{ fontWeight: 800 }}>
                                                <td colSpan={4} style={{ ...SUB_TD, textAlign: 'right' }}>
                                                    {t('salesReturns.return_total')}
                                                    {Math.abs(Number(cn.roundOff) || 0) > 0.004 && (
                                                        <span style={{ fontWeight: 500, color: 'var(--text-tertiary)' }}> ({t('retailerReturns.round_off')} {fmtINR(Number(cn.roundOff))})</span>
                                                    )}
                                                </td>
                                                <td style={{ ...SUB_TD, textAlign: 'right', color: '#f59e0b' }}>{fmtINR(Number(cn.returnTotal) || 0)}</td>
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>
                                {(cn.invoiceOutstandingBefore !== undefined || cn.invoicePaidAtReturn !== undefined) && (
                                    <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>
                                        {t('retailerReturns.at_return', {
                                            paid: fmtINR(Number(cn.invoicePaidAtReturn) || 0),
                                            before: fmtINR(Number(cn.invoiceOutstandingBefore) || 0),
                                            after: fmtINR(Number(cn.invoiceOutstandingAfter) || 0),
                                        })}
                                        {(Number(cn.accountCreditCreated) || 0) > 0 && ` · ${t('retailerReturns.credit_created', { amount: fmtINR(Number(cn.accountCreditCreated)) })}`}
                                    </div>
                                )}
                                {cn.notes && <div style={{ marginTop: '0.35rem', fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>{t('salesReturns.notes')}: {cn.notes}</div>}
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
