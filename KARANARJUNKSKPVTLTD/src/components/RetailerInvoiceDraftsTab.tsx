/**
 * Retailer detail page (Worklist → retailer) → "Drafts" tab.
 *
 * Lists the unfinished B2B GST invoices saved for THIS retailer with "Save as
 * Draft" on the B2B invoice page (retailers/{id}/invoiceDrafts — see
 * utils/b2bInvoiceDraft). Drafts are not invoices: nothing here touches sales,
 * outstanding, payments, stock or reports. "Open" continues the draft in the
 * normal B2B invoice form; saving it there as an invoice runs the usual
 * workflow (credit limit, stock, invoice number) and removes the draft.
 *
 * Only admin/analyst can read/write a retailer's subcollections under the
 * rules, so the page shows this tab only to them (canManageInvoiceDrafts).
 */
import { useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { runTransaction } from 'firebase/firestore';
import { AlertTriangle, FilePen, FileText, Loader2, Trash2 } from 'lucide-react';
import { db } from '../firebase';
import { getTenantDoc } from '../utils/tenantPath';
import { logAudit } from '../utils/auditLog';
import { formatINR } from '../utils/retailerCreditLimit';
import { formatOrderDate } from '../utils/retailerFinancials';
import {
    INVOICE_DRAFTS_SUBCOLLECTION, draftItemsSummary, draftTimestamp, type InvoiceDraft,
} from '../utils/b2bInvoiceDraft';
import type { DraftsState } from '../hooks/useRetailerInvoiceDrafts';

interface Props {
    tenantId: string;
    retailerId: string;
    drafts: InvoiceDraft[];
    state: DraftsState;
    /** Open / delete need the same permission as starting a new B2B invoice. */
    canEdit: boolean;
    audit: { userId: string; userName: string; userRole: string };
}

const fmtDate = (iso?: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : formatOrderDate(d);
};
const fmtSaved = (d: Date | null) => d
    ? `${formatOrderDate(d)} ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
    : 'Just now';

const TH: CSSProperties = { padding: '0.6rem 0.75rem', fontWeight: 600, whiteSpace: 'nowrap' };
const TD: CSSProperties = { padding: '0.7rem 0.75rem', verticalAlign: 'top' };

export default function RetailerInvoiceDraftsTab({ tenantId, retailerId, drafts, state, canEdit, audit }: Props) {
    const navigate = useNavigate();
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [error, setError] = useState('');

    const openDraft = (d: InvoiceDraft) =>
        navigate(`/b2b-invoice?retailerId=${encodeURIComponent(retailerId)}&draftId=${encodeURIComponent(d.id)}`);

    const removeDraft = async (d: InvoiceDraft) => {
        if (!window.confirm(`Delete draft ${d.draftNumber}? This cannot be undone. No invoice is affected.`)) return;
        setError('');
        setDeletingId(d.id);
        try {
            const ref = getTenantDoc(db, tenantId, 'retailers', retailerId, INVOICE_DRAFTS_SUBCOLLECTION, d.id);
            await runTransaction(db, async tx => {
                const current = (await tx.get(ref)).data();
                if (!current || (current.revision ?? 0) !== (d.revision ?? 0)) throw new Error('Draft changed');
                tx.delete(ref);
            });
            logAudit({
                db, tenantId, ...audit,
                module: 'B2B Invoice', action: 'Delete',
                entityName: d.draftNumber, entityId: d.id,
                description: `B2B invoice draft ${d.draftNumber} deleted · ${d.retailerName || ''} · ${formatINR(Number(d.netAmount) || 0)}`,
            });
        } catch (e) {
            console.error('Delete draft failed:', e);
            setError(`Could not delete draft ${d.draftNumber}. Please try again.`);
        } finally {
            setDeletingId(null);
        }
    };

    return (
        <div className="animate-fade-in">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
                <FileText size={18} color="var(--primary-light)" />
                <h3 style={{ margin: 0, fontSize: '1.05rem' }}>B2B Invoice Drafts</h3>
            </div>
            <p style={{ margin: '0 0 1.25rem', fontSize: '0.82rem', color: 'var(--text-tertiary)' }}>
                Unfinished invoices saved for this retailer. Drafts are not invoices — they do not affect sales, outstanding, payments or stock. Open a draft to continue it; it is removed once saved as an invoice.
            </p>

            {error && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.6rem 0.9rem', marginBottom: '1rem', borderRadius: '8px', background: 'hsla(0,84%,60%,0.08)', border: '1px solid hsla(0,84%,60%,0.3)', color: 'var(--danger)', fontSize: '0.85rem' }}>
                    <AlertTriangle size={16} /> {error}
                </div>
            )}

            {state === 'loading' ? (
                <div style={{ textAlign: 'center', padding: '2rem' }}><Loader2 className="animate-spin" style={{ margin: '0 auto' }} /></div>
            ) : state === 'error' ? (
                <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--danger)', fontSize: '0.9rem' }}>
                    Drafts could not be loaded. Check your connection and permissions, then reload.
                </div>
            ) : drafts.length === 0 ? (
                <div data-testid="drafts-empty" style={{ textAlign: 'center', padding: '2.5rem 1rem', color: 'var(--text-tertiary)' }}>
                    <FileText size={32} style={{ opacity: 0.4, marginBottom: '0.5rem' }} />
                    <div>No drafts for this retailer.</div>
                    <div style={{ fontSize: '0.8rem', marginTop: '0.25rem' }}>Use “Save as Draft” on the B2B GST invoice to save one.</div>
                </div>
            ) : (
                <div style={{ overflowX: 'auto' }}>
                    <table data-testid="drafts-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                        <thead>
                            <tr style={{ textAlign: 'left', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--surface-border)' }}>
                                <th style={TH}>Draft No.</th>
                                <th style={TH}>Invoice Date</th>
                                <th style={TH}>Items</th>
                                <th style={{ ...TH, textAlign: 'right' }}>Amount</th>
                                <th style={TH}>Last Saved</th>
                                {canEdit && <th style={{ ...TH, textAlign: 'right' }}>Actions</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {drafts.map(d => {
                                const rows = Array.isArray(d.rows) ? d.rows : [];
                                const count = Number(d.itemCount) || rows.length;
                                return (
                                    <tr key={d.id} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                        <td style={{ ...TD, fontWeight: 600, whiteSpace: 'nowrap' }}>{d.draftNumber || '—'}</td>
                                        <td style={{ ...TD, whiteSpace: 'nowrap' }}>{fmtDate(d.header?.invoiceDate)}</td>
                                        <td style={{ ...TD, minWidth: '200px' }}>
                                            <div style={{ fontWeight: 500 }}>{count} {count === 1 ? 'item' : 'items'}</div>
                                            <div style={{ fontSize: '0.78rem', color: 'var(--text-tertiary)' }}>{draftItemsSummary(rows)}</div>
                                        </td>
                                        <td style={{ ...TD, textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>{formatINR(Number(d.netAmount) || 0)}</td>
                                        <td style={{ ...TD, whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                                            {fmtSaved(draftTimestamp(d.updatedAt))}
                                            {d.updatedBy?.name && <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>by {d.updatedBy.name}</div>}
                                        </td>
                                        {canEdit && (
                                            <td style={{ ...TD, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                <div style={{ display: 'inline-flex', gap: '0.5rem' }}>
                                                    <button className="btn btn-primary" onClick={() => openDraft(d)} disabled={deletingId === d.id}
                                                        style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', padding: '0.4rem 0.9rem' }}>
                                                        <FilePen size={14} /> Open
                                                    </button>
                                                    <button className="btn" onClick={() => removeDraft(d)} disabled={deletingId === d.id} title={`Delete draft ${d.draftNumber}`}
                                                        style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', padding: '0.4rem 0.7rem', background: 'hsla(0,84%,60%,0.08)', color: 'var(--danger)', border: '1px solid hsla(0,84%,60%,0.3)' }}>
                                                        {deletingId === d.id ? <Loader2 className="animate-spin" size={14} /> : <Trash2 size={14} />}
                                                    </button>
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
