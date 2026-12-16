/**
 * Supplier ledger → "Debit Notes" tab: the debit notes raised to this supplier
 * (purchase returns and value-only debits), with a button to raise a new one.
 * The ledger page loads the notes and owns the totals; this file only lists
 * them, prints them and opens the entry form.
 */
import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ChevronDown, ChevronRight, FileMinus, Plus, Printer } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { formatIsoDate } from '../utils/billFilters';
import { fmtINR } from '../utils/gstCalculator';
import { openInvoicePrintWindow } from '../utils/printB2BInvoice';
import type { SupplierDebitNote } from '../utils/supplierDebitNote';
import { renderSupplierDebitNoteHtml } from '../utils/supplierDebitNoteHtml';
import SupplierDebitNoteModal, { type DebitNoteBillOption } from './SupplierDebitNoteModal';

interface Props {
    supplierId: string;
    supplierName: string;
    outstandingBalance: number;
    /** The supplier's saved purchase bills, for the form's picker. */
    bills: DebitNoteBillOption[];
    debitNotes: SupplierDebitNote[];
    /** True when the debit notes could not be read (role or rules): the list may be incomplete. */
    readFailed: boolean;
    /** Reload the ledger after a debit note is saved. */
    onChanged: () => void;
}

const money = (n: unknown) => `₹${fmtINR(Number(n) || 0)}`;
const qtyText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

export default function SupplierDebitNotesTab({ supplierId, supplierName, outstandingBalance, bills, debitNotes, readFailed, onChanged }: Props) {
    const { t } = useTranslation();
    const T = (key: string, options?: Record<string, unknown>) => t(`debitNote.${key}`, options) as string;
    const { tenantId, userRole } = useAuth();
    const [adding, setAdding] = useState(false);
    const [open, setOpen] = useState<Set<string>>(new Set());

    // The security rules let admin and analyst write supplier records; other roles only see the list.
    const canAdd = userRole === 'admin' || userRole === 'analyst';
    const total = debitNotes.reduce((s, n) => s + (Number(n.totalAmount) || 0), 0);

    const toggle = (id: string) => setOpen(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const print = async (note: SupplierDebitNote) => {
        if (!tenantId) return;
        const branding = await fetchInvoiceBranding(tenantId).catch(() => null);
        openInvoicePrintWindow(renderSupplierDebitNoteHtml(note, branding));
    };

    return (
        <div>
            <div className="gstreg-toolbar-row">
                <h3 className="gstreg-heading gstreg-heading--flush">
                    <FileMinus size={16} className="gstreg-heading-icon" /> {T('tab')}
                    <span className="gstreg-count">({debitNotes.length})</span>
                </h3>
                {debitNotes.length > 0 && <span className="gstreg-count">{T('list_total', { amount: money(total) })}</span>}
                {canAdd && (
                    <div className="sr-export-group">
                        <button type="button" className="sr-export-btn sr-export-btn--solid" onClick={() => setAdding(true)}>
                            <Plus size={16} /> {T('new')}
                        </button>
                    </div>
                )}
            </div>

            <p className="gstreg-note gstreg-note--spaced">{T('intro')}</p>
            {readFailed && <div className="gstreg-alert" role="status">{T('read_failed')}</div>}

            {debitNotes.length === 0 ? (
                <div className="gstreg-empty"><AlertCircle size={32} /><p>{T('empty')}</p></div>
            ) : (
                <div className="gstreg-scroll">
                    <table className="gstreg-table">
                        <thead><tr>
                            <th>{T('col_note_no')}</th>
                            <th>{T('date')}</th>
                            <th>{T('col_against')}</th>
                            <th>{T('kind')}</th>
                            <th>{T('reason')}</th>
                            <th className="gstreg-num">{T('col_taxable')}</th>
                            <th className="gstreg-num">{T('col_gst_amount')}</th>
                            <th className="gstreg-num">{T('total_short')}</th>
                            <th />
                        </tr></thead>
                        <tbody>
                            {debitNotes.map(n => {
                                const isOpen = open.has(n.id);
                                return (
                                    <Fragment key={n.id}>
                                        <tr>
                                            <td className="gstreg-no">
                                                <button type="button" className="gstreg-link gstreg-link--row" onClick={() => toggle(n.id)} aria-expanded={isOpen}>
                                                    {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {n.noteNumber || n.id.slice(-6).toUpperCase()}
                                                </button>
                                            </td>
                                            <td className="gstreg-date">{n.noteDate ? formatIsoDate(n.noteDate) : '—'}</td>
                                            <td>
                                                {n.purchaseInvoiceNumber || '—'}
                                                {n.purchaseInvoiceDate && <div className="gstreg-muted">{formatIsoDate(n.purchaseInvoiceDate)}</div>}
                                            </td>
                                            <td><span className="gstreg-badge gstreg-badge--flush" data-kind={n.noteKind === 'goods' ? 'warn' : 'gst'}>{T(n.noteKind === 'goods' ? 'kind_goods' : 'kind_value')}</span></td>
                                            <td>{n.reason || '—'}</td>
                                            <td className="gstreg-num">{money(n.taxableAmount)}</td>
                                            <td className="gstreg-num gstreg-cgst">{money(n.gstAmount)}</td>
                                            <td className="gstreg-num gstreg-strong">{money(n.totalAmount)}</td>
                                            <td className="gstreg-num">
                                                <button type="button" className="docm-row-btn" onClick={() => print(n)} title={T('print')}>
                                                    <Printer size={13} /> {T('print_short')}
                                                </button>
                                            </td>
                                        </tr>
                                        {isOpen && (
                                            <tr>
                                                <td colSpan={9} className="gstreg-subrow">
                                                    <table className="gstreg-table">
                                                        <thead><tr>
                                                            <th>{T('col_item')}</th>
                                                            <th>{T('col_batch')}</th>
                                                            <th className="gstreg-num">{T('col_return_qty')}</th>
                                                            <th className="gstreg-num">{T('col_rate')}</th>
                                                            <th className="gstreg-num">{T('col_gst')}</th>
                                                            <th className="gstreg-num">{T('col_taxable')}</th>
                                                            <th className="gstreg-num">{T('col_gst_amount')}</th>
                                                            <th className="gstreg-num">{T('col_amount')}</th>
                                                        </tr></thead>
                                                        <tbody>
                                                            {(n.lines || []).map(l => (
                                                                <tr key={l.lineIdx}>
                                                                    <td className="gstreg-party">{l.productName}</td>
                                                                    <td className="gstreg-gstin">{l.batchNumber || '—'}</td>
                                                                    <td className="gstreg-num">{l.returnQty ? qtyText(l.returnQty) : '—'}</td>
                                                                    <td className="gstreg-num">{money(l.rateWithoutGst)}</td>
                                                                    <td className="gstreg-num">{l.gstPct}%</td>
                                                                    <td className="gstreg-num">{money(l.taxable)}</td>
                                                                    <td className="gstreg-num gstreg-cgst">{money(l.gst)}</td>
                                                                    <td className="gstreg-num gstreg-strong">{money(l.amount)}</td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                    {n.notes && <p className="gstreg-net">{T('notes')}: {n.notes}</p>}
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
                                );
                            })}
                        </tbody>
                        <tfoot><tr>
                            <td colSpan={7}>{T('total_short')}</td>
                            <td className="gstreg-num">{money(total)}</td>
                            <td />
                        </tr></tfoot>
                    </table>
                </div>
            )}

            {adding && (
                <SupplierDebitNoteModal supplierId={supplierId} supplierName={supplierName} outstandingBalance={outstandingBalance}
                    bills={bills} onClose={() => setAdding(false)} onSaved={onChanged} />
            )}
        </div>
    );
}
