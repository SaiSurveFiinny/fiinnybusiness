import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    FileText, Search, Loader2, ExternalLink, Printer,
    Receipt, IndianRupee, AlertCircle, Clock,
    CheckSquare, X, Trash2, BadgeCheck, CalendarDays, Lock, Download, AlertTriangle, SlidersHorizontal, RotateCcw,
    ChevronDown, FileSpreadsheet, FileType,
} from 'lucide-react';
import { onSnapshot, updateDoc, writeBatch, serverTimestamp, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';
import { logAudit } from '../utils/auditLog';
import { useSalesFilter, fetchSalesOrdersByRetailerIds } from '../hooks/useSalesFilter';
import { printB2BInvoice } from '../utils/printB2BInvoice';
import BillExportFilters, { FilterLabel, Seg, type PartyOption } from '../components/BillExportFilters';
import {
    type BillFilterState, defaultBillFilters, hasActiveBillFilters, inPeriod, matchesGst, matchesParty,
    partyKey, normalizeGstin, gstinStatus, formatIsoDate, toIsoDate, periodLabel, periodSlug,
} from '../utils/billFilters';
import { salesFigures, salesInvoiceIso } from '../utils/billFigures';
import { isLiveSalesOrder, resolveBillAmount } from '../utils/salesReport';
import {
    b2bInvoiceFigures, compareB2BInvoices, isPaidInvoice, isPendingInvoice, matchesB2BInvoiceSearch, matchesReturnFilter,
    RETURN_STATE_LABEL, type ReturnFilter,
} from '../utils/b2bInvoiceList';
import { downloadB2BInvoices, type B2BInvoiceExportFormat, type B2BInvoiceExportRow } from '../utils/b2bInvoicesExport';
import { exportBillsZip } from '../utils/caExport';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';

const LIST_EXPORT_OPTIONS: { format: B2BInvoiceExportFormat; label: string; Icon: typeof FileText }[] = [
    { format: 'pdf', label: 'PDF', Icon: FileText },
    { format: 'excel', label: 'Excel (.xlsx)', Icon: FileSpreadsheet },
    { format: 'csv', label: 'CSV', Icon: FileType },
];
const RETURN_FILTER_LABEL: Record<ReturnFilter, string> = { all: 'All', none: 'No return', partial: 'Partial', full: 'Fully returned' };

// ─── Types ──────────────────────────────────────────────────────────────────

const TRACKING_STATUSES = ['confirmed', 'dispatched', 'delivered', 'cancelled'] as const;
type TrackingStatus = typeof TRACKING_STATUSES[number];

const TRACKING_BADGE: Record<TrackingStatus, { label: string; bg: string; color: string }> = {
    confirmed:  { label: 'Order Placed', bg: 'rgba(245,158,11,0.12)',  color: '#f59e0b' },
    dispatched: { label: 'Dispatched',   bg: 'rgba(56,189,248,0.12)',  color: '#38bdf8' },
    delivered:  { label: 'Delivered',    bg: 'rgba(16,185,129,0.12)',  color: '#10b981' },
    cancelled:  { label: 'Cancelled',    bg: 'rgba(239,68,68,0.10)',   color: '#ef4444' },
};

function TrackingBadge({ status }: { status?: string }) {
    const s = status as TrackingStatus;
    const cfg = TRACKING_STATUSES.includes(s) ? TRACKING_BADGE[s] : null;
    if (!cfg) return <span style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>—</span>;
    return (
        <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '0.2rem 0.6rem', borderRadius: '99px', background: cfg.bg, color: cfg.color, whiteSpace: 'nowrap' }}>
            {cfg.label}
        </span>
    );
}

interface B2BInvoice {
    id: string;
    orderNumber?: string;
    retailerId?: string;
    retailerName?: string;
    grandTotal?: number;
    netAmount?: number;
    totalAmount?: number;
    amountPaid?: number;
    paymentStatus?: string;
    status?: string;
    modeOfPayment?: string;
    invoiceDate?: string;
    dueDate?: string;
    invoiceType?: string;
    buyerGstin?: string;
    deleted?: boolean;
    returnTotal?: number;
    returnIds?: string[];
    createdAt?: { toDate?: () => Date };
}

// Amounts can live under a few legacy field names — read whichever is present.
// (Used by the Mark Paid / Pending actions, which record the billed total as before.)
const amountOf = resolveBillAmount;
const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

const ORDER_STATUSES = ['confirmed', 'dispatched', 'delivered'];

const isOrderLocked = (o: B2BInvoice): boolean =>
    o.status !== 'delivered' && !(o as any).manuallyUnlocked;
const PAYMENT_MODES = ['Cash', 'UPI', 'Cheque', 'NEFT', 'RTGS', 'Credit', 'Online'];

// ─── Component ──────────────────────────────────────────────────────────────

export default function B2BInvoiceWorklistPage() {
    const navigate = useNavigate();
    const { tenantId, userRole, currentUser, userName } = useAuth();
    const isSales = userRole === 'sales';
    const isViewOnly = isSales || userRole === 'retailer';
    const { allowedRetailerIds, filterLoading } = useSalesFilter();
    const [invoices, setInvoices] = useState<B2BInvoice[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [payFilter, setPayFilter] = useState<'all' | 'paid' | 'pending'>('all');

    // ── CA export filters (month / date / range, shop owner, GSTIN) ─────────
    const [billFilters, setBillFilters] = useState<BillFilterState>(defaultBillFilters);
    const [showCaFilters, setShowCaFilters] = useState(false);
    const [retailerGstin, setRetailerGstin] = useState<Map<string, string>>(new Map());
    const [exportProgress, setExportProgress] = useState<{ done: number; total: number } | null>(null);
    const canExport = userRole !== 'retailer';

    // ── Bulk selection & quick actions ───────────────────────────────────────
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [working, setWorking] = useState(false);
    const [showBulkDelete, setShowBulkDelete] = useState(false);
    // Returns and credit notes are raised from POS Billing → Order History (and listed in
    // Sales Returns); this list shows their effect on each invoice and filters by it.
    const [returnFilter, setReturnFilter] = useState<ReturnFilter>('all');

    // List export (PDF / Excel / CSV) — always the rows on screen, in table order.
    const [listMenuOpen, setListMenuOpen] = useState(false);
    const [listExporting, setListExporting] = useState(false);
    const listExportingRef = useRef(false); // blocks a second click before React re-renders
    const listMenuRef = useRef<HTMLDivElement>(null);

    const toggleSelect = (id: string) => setSelectedIds(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const clearSelection = () => setSelectedIds(new Set());

    useEffect(() => {
        if (!tenantId || filterLoading) return;
        setLoading(true);

        if (allowedRetailerIds === null) {
            // Admin/analyst: real-time listener, no restriction
            const q = getTenantCollection(db, tenantId, 'salesOrders');
            const unsub = onSnapshot(q, snap => {
                setInvoices(snap.docs.map(d => ({ id: d.id, ...d.data() }) as B2BInvoice).filter(o => o.invoiceType === 'B2B_GST' && isLiveSalesOrder(o))
                    .sort(compareB2BInvoices));
                setLoading(false);
            }, () => setLoading(false));
            return () => unsub();
        }

        // Sales user: one-shot query scoped to allowed retailer IDs
        fetchSalesOrdersByRetailerIds(tenantId, allowedRetailerIds)
            .then(docs => {
                const list = docs
                    .map(d => ({ id: d.id, ...d.data() }) as B2BInvoice)
                    .filter(o => o.invoiceType === 'B2B_GST' && isLiveSalesOrder(o)) // deleted = in Recently Deleted
                    .sort(compareB2BInvoices); // same order as the admin view (was entry time)
                setInvoices(list);
            })
            .catch(() => setInvoices([]))
            .finally(() => setLoading(false));
    }, [tenantId, filterLoading, allowedRetailerIds === null ? 'all' : Array.from(allowedRetailerIds).sort().join(',')]);

    // GSTIN on the customer profile — used when an invoice was raised without one.
    useEffect(() => {
        if (!tenantId || !canExport) return;
        getDocs(getTenantCollection(db, tenantId, 'retailers'))
            .then(snap => {
                const m = new Map<string, string>();
                snap.docs.forEach(d => { const g = normalizeGstin(d.data().gstin); if (g) m.set(d.id, g); });
                setRetailerGstin(m);
            })
            .catch(() => { /* role can't list customers — invoice GSTIN only */ });
    }, [tenantId, canExport]);

    /** Invoice's own GSTIN, else the customer's profile GSTIN. */
    const gstinOf = (o: B2BInvoice): { gstin: string; fromProfile: boolean } => {
        const own = normalizeGstin(o.buyerGstin);
        const prof = o.retailerId ? retailerGstin.get(o.retailerId) : undefined;
        // A typo on the invoice shouldn't hide a correct GSTIN we hold on the profile.
        if (own && (gstinStatus(own) === 'valid' || !prof || gstinStatus(prof) !== 'valid')) return { gstin: own, fromProfile: false };
        return prof ? { gstin: prof, fromProfile: true } : { gstin: '', fromProfile: false };
    };

    const partyOptions = useMemo<PartyOption[]>(() => {
        const m = new Map<string, PartyOption>();
        invoices.forEach(o => {
            const k = partyKey(o.retailerName || 'Walk-in');
            const cur = m.get(k);
            if (cur) cur.count++; else m.set(k, { key: k, label: (o.retailerName || 'Walk-in').trim(), count: 1 });
        });
        return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
    }, [invoices]);

    // Period + shop-owner narrowing (before GSTIN, so the GSTIN buttons can show counts).
    const inScope = useMemo(() => invoices.filter(o =>
        inPeriod(salesInvoiceIso(o), billFilters) && matchesParty(o.retailerName || 'Walk-in', billFilters),
    ), [invoices, billFilters]);

    // One set of return-adjusted figures per invoice: table, cards, filters and exports all read it.
    const figures = useMemo(() => new Map(invoices.map(o => [o.id, b2bInvoiceFigures(o)])), [invoices]);
    const fig = (o: B2BInvoice) => figures.get(o.id) ?? b2bInvoiceFigures(o);

    // "Fully paid" = nothing outstanding, the same rule as the Paid pill and Outstanding column.
    // Counts follow period, shop owner and GSTIN (as before); returns are counted on the same base.
    const paymentCounts = useMemo(() => {
        const base = inScope.filter(o => matchesGst(gstinOf(o).gstin, billFilters.gst));
        const paid = base.filter(o => isPaidInvoice(fig(o))).length;
        return {
            paid, pending: base.filter(o => isPendingInvoice(fig(o))).length,
            returns: {
                none: base.filter(o => fig(o).returnState === 'none').length,
                partial: base.filter(o => fig(o).returnState === 'partial').length,
                full: base.filter(o => fig(o).returnState === 'full').length,
            },
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [inScope, billFilters.gst, retailerGstin, figures]);

    const gstCounts = useMemo(() => {
        const withG = inScope.filter(o => gstinStatus(gstinOf(o).gstin) === 'valid').length;
        return { with: withG, without: inScope.length - withG };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [inScope, retailerGstin]);

    // The table's rows, in table order — and exactly what the list export writes.
    const filtered = useMemo(() => inScope.filter(o => {
        if (!matchesGst(gstinOf(o).gstin, billFilters.gst)) return false;
        const f = fig(o);
        if (payFilter === 'paid' && !isPaidInvoice(f)) return false;
        if (payFilter === 'pending' && !isPendingInvoice(f)) return false;
        if (!matchesReturnFilter(f, returnFilter)) return false;
        return matchesB2BInvoiceSearch(search, o);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [inScope, search, payFilter, returnFilter, billFilters.gst, retailerGstin, figures]);

    // Totals of what's on screen — what the CA will receive.
    const filteredTotals = useMemo(() => filtered.reduce((t, o) => {
        const f = salesFigures({ ...o, buyerGstin: gstinOf(o).gstin });
        if (!isLiveSalesOrder(o)) return t;
        t.taxable += f.taxable; t.tax += f.totalTax; t.total += fig(o).net; t.returned += fig(o).returned;
        return t;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, { taxable: 0, tax: 0, total: 0, returned: 0 }), [filtered, retailerGstin, figures]);

    const advancedActive = hasActiveBillFilters(billFilters) || returnFilter !== 'all';
    const anyFilterActive = advancedActive || payFilter !== 'all' || search.trim() !== '';
    const clearAllFilters = () => {
        setSearch('');
        setPayFilter('all');
        setReturnFilter('all');
        setBillFilters(prev => ({ ...defaultBillFilters(), month: prev.month }));
    };

    // ── List export (PDF / Excel / CSV): the rows shown, in table order ──────
    useEffect(() => {
        if (!listMenuOpen) return;
        const onPointerDown = (e: MouseEvent) => {
            if (!listMenuRef.current?.contains(e.target as Node)) setListMenuOpen(false);
        };
        const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setListMenuOpen(false); };
        document.addEventListener('mousedown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [listMenuOpen]);

    /** Active filters, worded for the PDF heading (describes state only). */
    const filterSummary = () => [
        billFilters.periodMode !== 'all' ? `Period: ${periodLabel(billFilters)}` : '',
        billFilters.parties.length ? `Shop owner: ${partyOptions.filter(p => billFilters.parties.includes(p.key)).map(p => p.label).join(', ')}` : '',
        billFilters.gst === 'with' ? 'With GSTIN' : billFilters.gst === 'without' ? 'No GSTIN' : '',
        payFilter === 'paid' ? 'Payment: Paid' : payFilter === 'pending' ? 'Payment: Pending' : '',
        returnFilter !== 'all' ? `Returns: ${RETURN_FILTER_LABEL[returnFilter]}` : '',
        search.trim() ? `Search: "${search.trim()}"` : '',
    ].filter(Boolean).join(' · ');

    const exportList = async (format: B2BInvoiceExportFormat) => {
        setListMenuOpen(false);
        if (listExportingRef.current) return;
        if (filtered.length === 0) { alert('No invoices to export with the current filters.'); return; }
        listExportingRef.current = true;
        setListExporting(true);
        try {
            await new Promise(resolve => setTimeout(resolve, 0)); // let the spinner paint
            const rows: B2BInvoiceExportRow[] = filtered.map(o => {
                const f = fig(o);
                return {
                    invoiceDate: salesInvoiceIso(o) ?? '',
                    invoiceNo: o.orderNumber || o.id.slice(-8).toUpperCase(),
                    customer: o.retailerName || 'Walk-in',
                    gstin: gstinOf(o).gstin,
                    billed: f.billed, returned: f.returned, net: f.net, applied: f.applied,
                    excessPaid: f.excessPaid, outstanding: f.outstanding,
                    payment: f.payment, returnStatus: RETURN_STATE_LABEL[f.returnState],
                };
            });
            await downloadB2BInvoices(format, rows, filterSummary());
            logAudit({ db, tenantId: tenantId!, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown', module: 'B2B Invoice', action: 'Export', entityName: `${rows.length} B2B invoice(s)`, description: `Exported the B2B invoice list (${format.toUpperCase()}) · ${rows.length} row(s)${filterSummary() ? ` · ${filterSummary()}` : ''}` });
        } catch (e) {
            console.error('B2B invoice list export failed', e);
            alert('Export failed. Please try again.');
        } finally {
            listExportingRef.current = false;
            setListExporting(false);
        }
    };

    // Export the ticked invoices, or everything the filters show. Cancelled ones never go to the CA.
    const exportPdfs = async () => {
        if (!tenantId || exportProgress) return;
        const base = selectedIds.size > 0 ? filtered.filter(o => selectedIds.has(o.id)) : filtered;
        const bills = base
            .filter(o => o.status !== 'cancelled' && !o.deleted)
            .map(o => ({ ...o, buyerGstin: gstinOf(o).gstin }))
            .sort((a, b) => (salesInvoiceIso(a) ?? '').localeCompare(salesInvoiceIso(b) ?? '') || String(a.orderNumber ?? '').localeCompare(String(b.orderNumber ?? ''), undefined, { numeric: true }));
        const skipped = base.length - bills.length;
        if (bills.length === 0) { alert('No invoices to export with the current filters.'); return; }
        if (bills.length > 300 && !confirm(`Export ${bills.length} invoices as PDFs? This can take a minute.`)) return;
        setExportProgress({ done: 0, total: bills.length });
        try {
            const branding = await fetchInvoiceBranding(tenantId);
            const res = await exportBillsZip({
                kind: 'sales', bills, branding,
                periodLabel: periodLabel(billFilters), periodSlug: periodSlug(billFilters),
                onProgress: (done, total) => setExportProgress({ done, total }),
            });
            logAudit({ db, tenantId, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown', module: 'B2B Invoice', action: 'Export', entityName: `${res.count} B2B invoice(s)`, description: `Exported ${res.count} invoice PDFs (ZIP) · ${periodLabel(billFilters)}${billFilters.gst === 'with' ? ' · with GSTIN only' : ''}` });
            const notes = [
                skipped ? `${skipped} cancelled invoice(s) were left out.` : '',
                res.failed.length ? `Could not create PDF for: ${res.failed.join(', ')}` : '',
            ].filter(Boolean);
            if (notes.length) alert(`Downloaded ${res.fileName}\n\n${notes.join('\n')}`);
        } catch (e) {
            console.error('Invoice export failed', e);
            alert('Export failed. Please try again.');
        } finally {
            setExportProgress(null);
        }
    };

    const kpi = useMemo(() => ({
        count: filtered.length,
        totalInvoiced: filtered.reduce((s, o) => s + fig(o).net, 0),
        totalBilled: filtered.reduce((s, o) => s + fig(o).billed, 0),
        totalReturned: filtered.reduce((s, o) => s + fig(o).returned, 0),
        totalOutstanding: filtered.reduce((s, o) => s + fig(o).outstanding, 0),
        overdue: filtered.filter(o => fig(o).outstanding > 0 && o.dueDate && new Date(o.dueDate) < new Date()).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [filtered, figures]);

    const markPayment = async (o: B2BInvoice, status: 'Paid' | 'Pending') => {
        if (!tenantId) return;
        const total = amountOf(o);
        await updateDoc(getTenantDoc(db, tenantId, 'salesOrders', o.id), {
            paymentStatus: status,
            amountPaid: status === 'Paid' ? total : 0,
            status: status === 'Paid' ? 'paid' : (o.status === 'paid' ? 'pending' : (o.status || 'pending')),
            updatedAt: serverTimestamp(),
        });
        logAudit({ db, tenantId, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown', module: 'B2B Invoice', action: 'Record Payment', entityName: o.retailerName || o.orderNumber || o.id, entityId: o.id, description: `Payment marked as ${status} · ${o.orderNumber || o.id} · ₹${total.toLocaleString('en-IN')}`, before: { paymentStatus: o.paymentStatus || 'Pending' }, after: { paymentStatus: status } });
    };

    const selectAllFiltered = () => setSelectedIds(new Set(filtered.map(o => o.id)));

    // Apply a patch to every selected invoice in one atomic batch.
    const applyToSelected = async (patch: (o: B2BInvoice) => Record<string, unknown>) => {
        if (!tenantId || selectedIds.size === 0) return;
        setWorking(true);
        try {
            const batch = writeBatch(db);
            invoices.filter(o => selectedIds.has(o.id)).forEach(o => {
                batch.update(getTenantDoc(db, tenantId, 'salesOrders', o.id), { ...patch(o), updatedAt: serverTimestamp() });
            });
            await batch.commit();
            clearSelection();
        } catch (e) {
            console.error('Bulk update failed', e);
            alert('Bulk update failed. Please try again.');
        } finally {
            setWorking(false);
        }
    };

    const bulkPayment = (status: 'Paid' | 'Pending') => applyToSelected(o => status === 'Paid'
        ? { paymentStatus: 'Paid', amountPaid: amountOf(o), status: 'paid' }
        : { paymentStatus: 'Pending', amountPaid: 0, status: o.status === 'paid' ? 'pending' : (o.status || 'pending') });

    const bulkOrderStatus = async (value: string) => {
        if (!value) return;
        const affected = invoices.filter(o => selectedIds.has(o.id));
        await applyToSelected(() => ({ status: value }));
        logAudit({ db, tenantId: tenantId!, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown', module: 'B2B Invoice', action: 'Status Change', entityName: `${affected.length} invoice(s)`, description: `Bulk status → ${value} on: ${affected.map(o => o.orderNumber || o.id).join(', ')}`, after: { status: value } });
    };
    const bulkPaymentMode = (value: string) => { if (value) applyToSelected(() => ({ modeOfPayment: value })); };
    const bulkInvoiceDate = (value: string) => { if (value) applyToSelected(() => ({ invoiceDate: value })); };
    const bulkDueDate = (value: string) => { if (value) applyToSelected(() => ({ dueDate: value })); };

    const bulkDelete = async () => {
        if (!tenantId || selectedIds.size === 0) return;
        setWorking(true);
        const deletedInvoices = invoices.filter(o => selectedIds.has(o.id));
        try {
            const batch = writeBatch(db);
            [...selectedIds].forEach(id => batch.delete(getTenantDoc(db, tenantId, 'salesOrders', id)));
            await batch.commit();
            logAudit({ db, tenantId, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown', module: 'B2B Invoice', action: 'Delete', entityName: `${selectedIds.size} B2B invoice(s)`, description: `Bulk deleted ${selectedIds.size} invoice(s): ${deletedInvoices.map(o => o.orderNumber || o.id).join(', ')}` });
            clearSelection();
            setShowBulkDelete(false);
        } catch (e) {
            console.error('Bulk delete failed', e);
            alert('Bulk delete failed. Please try again.');
        } finally {
            setWorking(false);
        }
    };

    // Invoice date is what goes on the bill and into GST returns; entry date shows on hover.
    const dateStr = (o: B2BInvoice) => formatIsoDate(salesInvoiceIso(o));
    const enteredStr = (o: B2BInvoice) => {
        const iso = toIsoDate(o.createdAt);
        return iso ? `Entered on ${formatIsoDate(iso)}` : '';
    };

    const isOverdue = (o: B2BInvoice) =>
        fig(o).outstanding > 0 && !!o.dueDate && new Date(o.dueDate) < new Date();

    // Bulk-bar control styles (white controls on the primary background).
    const pillBtn: React.CSSProperties = { padding: '0.3rem 0.7rem', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.5)', background: 'transparent', color: '#fff', fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' };
    const ctrl: React.CSSProperties = { padding: '0.35rem 0.5rem', borderRadius: '6px', border: 'none', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', background: '#fff', color: 'var(--text-primary)' };
    const actBtn = (c: string): React.CSSProperties => ({ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.35rem 0.7rem', borderRadius: '6px', border: 'none', background: '#fff', color: c, fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' });
    const dateLabel: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: '0.25rem', color: '#fff', fontSize: '0.72rem', fontWeight: 600 };
    const dateInput: React.CSSProperties = { padding: '0.2rem 0.3rem', borderRadius: '6px', border: 'none', fontSize: '0.72rem', fontFamily: 'inherit' };

    return (
        <div>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                    <h1 className="primary-gradient-text" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.35rem' }}>
                        <FileText size={28} /> B2B Invoices
                    </h1>
                    <p style={{ color: 'var(--text-secondary)' }}>Every B2B GST invoice across all customers — work payments in one place.</p>
                </div>
                {!isViewOnly && (
                    <button className="btn btn-primary" onClick={() => navigate('/b2b-invoice')} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <FileText size={16} /> New B2B Invoice
                    </button>
                )}
            </div>

            {/* KPI Cards */}
            {!loading && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem', marginBottom: '2rem' }}>
                    {[
                        { label: 'Total Invoices', value: kpi.count.toString(), icon: Receipt, border: '#38bdf8', bg: 'rgba(56,189,248,0.07)' },
                        { label: 'Net Invoiced', value: `₹${kpi.totalInvoiced.toLocaleString('en-IN')}`, icon: IndianRupee, border: '#0ea5e9', bg: 'rgba(14,165,233,0.07)',
                            note: kpi.totalReturned > 0 ? `${inr(kpi.totalBilled)} billed − ${inr(kpi.totalReturned)} returned` : '' },
                        { label: 'Unpaid on invoices', value: `₹${kpi.totalOutstanding.toLocaleString('en-IN')}`, icon: AlertCircle, border: '#f59e0b', bg: 'rgba(245,158,11,0.07)' },
                        { label: 'Overdue', value: kpi.overdue.toString(), icon: Clock, border: '#ef4444', bg: 'rgba(239,68,68,0.07)' },
                    ].map(c => (
                        <div key={c.label} className="glass-panel" style={{ padding: '1rem 1.25rem', borderLeft: `4px solid ${c.border}`, background: c.bg }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                <div>
                                    <p style={{ color: 'var(--text-secondary)', fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.2rem' }}>{c.label}</p>
                                    <h2 style={{ margin: 0, fontWeight: 800, fontSize: '1.5rem', color: c.border }}>{c.value}</h2>
                                    {'note' in c && c.note && <p style={{ margin: '0.2rem 0 0', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{c.note}</p>}
                                </div>
                                <div style={{ background: `${c.border}22`, borderRadius: '10px', padding: '0.55rem', flexShrink: 0 }}>
                                    <c.icon size={18} color={c.border} />
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Filter bar */}
            <div className="glass-panel sr-toolbar" style={{ padding: '1rem 1.25rem', marginBottom: '1.5rem', display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ flex: '1 1 240px', position: 'relative' }}>
                    <Search size={16} style={{ position: 'absolute', left: '0.85rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
                    <input type="text" placeholder="Search by invoice no. or customer…" className="input-field" aria-label="Search by invoice no. or customer"
                        style={{ paddingLeft: '2.2rem', paddingRight: '2.2rem', margin: 0, height: '38px' }} value={search} onChange={e => setSearch(e.target.value)} />
                    {search && (
                        <button type="button" className="sr-search-clear" onClick={() => setSearch('')} title="Clear search" aria-label="Clear search">
                            <X size={15} />
                        </button>
                    )}
                </div>
                <div style={{ display: 'flex', gap: '0.35rem' }} role="group" aria-label="Payment">
                    {([['all', 'All', undefined], ['pending', 'Pending', paymentCounts.pending], ['paid', 'Paid', paymentCounts.paid]] as const).map(([val, label, count]) => (
                        <button key={val} onClick={() => setPayFilter(val)} aria-pressed={payFilter === val}
                            title={val === 'paid' ? 'Nothing left to collect after returns (fully returned invoices are under Returns)' : val === 'pending' ? 'Something still to collect after returns' : undefined}
                            style={{ padding: '0.4rem 1rem', borderRadius: '20px', border: `1px solid ${payFilter === val ? 'var(--primary-light)' : 'var(--surface-border)'}`, background: payFilter === val ? 'var(--primary-light)' : 'transparent', color: payFilter === val ? '#fff' : 'var(--text-secondary)', fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                            {label}{count !== undefined ? ` (${count})` : ''}
                        </button>
                    ))}
                </div>
                <button type="button" onClick={() => setShowCaFilters(v => !v)} aria-expanded={showCaFilters || advancedActive}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.4rem 0.9rem', borderRadius: '20px', border: `1px solid ${showCaFilters || advancedActive ? 'var(--primary-light)' : 'var(--surface-border)'}`, background: advancedActive ? 'rgba(16,185,129,0.12)' : 'transparent', color: showCaFilters || advancedActive ? 'var(--primary-light)' : 'var(--text-secondary)', fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                    <SlidersHorizontal size={14} /> Filters{advancedActive ? ' •' : ''}
                </button>
                {anyFilterActive && (
                    <button type="button" className="sr-reset" onClick={clearAllFilters} style={{ marginLeft: 0 }} title="Clear search and every filter">
                        <X size={14} /> Clear all
                    </button>
                )}
                <span aria-live="polite" style={{ color: 'var(--text-tertiary)', fontSize: '0.82rem', marginLeft: 'auto' }}>
                    {filtered.length !== invoices.length ? `${filtered.length} of ${invoices.length} invoices` : `${filtered.length} invoice${filtered.length === 1 ? '' : 's'}`}
                </span>
                {canExport && (
                    <div ref={listMenuRef} className="sr-export-anchor">
                        <button type="button" className="sr-export-btn sr-export-btn--outline" style={{ height: '36px' }}
                            onClick={() => setListMenuOpen(open => !open)}
                            disabled={listExporting || loading || filtered.length === 0}
                            title={filtered.length === 0 ? 'No invoices to export with the current filters' : 'Download the invoices shown, in this order, as PDF, Excel or CSV'}
                            aria-haspopup="menu" aria-expanded={listMenuOpen}>
                            {listExporting
                                ? <><Loader2 size={15} className="animate-spin" /> Exporting…</>
                                : <><Download size={15} /> Export <span className="sr-export-sep" aria-hidden="true" /> <ChevronDown size={15} className="sr-export-chevron" /></>}
                        </button>
                        {listMenuOpen && filtered.length > 0 && (
                            <div role="menu" className="sr-export-menu">
                                <div className="sr-export-menu-head">{filtered.length} invoice{filtered.length === 1 ? '' : 's'}</div>
                                {LIST_EXPORT_OPTIONS.map(({ format, label, Icon }) => (
                                    <button key={format} type="button" role="menuitem" className="sr-export-option" onClick={() => exportList(format)}>
                                        <span className="sr-export-option-icon" data-format={format}><Icon size={16} /></span>
                                        <span className="sr-export-option-label">{label}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}
                {canExport && (
                    <button type="button" className="btn btn-primary" onClick={exportPdfs} disabled={!!exportProgress || filtered.length === 0}
                        title={selectedIds.size > 0 ? 'Download the ticked invoices as PDFs in one ZIP' : 'Download every invoice shown as PDFs in one ZIP'}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', height: '36px', padding: '0 1rem', fontSize: '0.85rem', opacity: filtered.length === 0 ? 0.5 : 1 }}>
                        {exportProgress
                            ? <><Loader2 size={15} className="animate-spin" /> Creating PDFs {exportProgress.done}/{exportProgress.total}</>
                            : <><Download size={15} /> Export PDFs (ZIP){selectedIds.size > 0 ? ` · ${selectedIds.size}` : ''}</>}
                    </button>
                )}
                {(showCaFilters || advancedActive) && (
                    <div style={{ flexBasis: '100%', borderTop: '1px solid var(--surface-border)', paddingTop: '0.85rem' }}>
                        <BillExportFilters value={billFilters} onChange={setBillFilters} partyOptions={partyOptions} partyNoun="Shop owner" gstCounts={gstCounts}
                            payment={payFilter} onPaymentChange={setPayFilter} paymentCounts={paymentCounts}>
                            <FilterLabel inline><RotateCcw size={13} /> Returns</FilterLabel>
                            <Seg
                                options={(['all', 'none', 'partial', 'full'] as const).map(v => [v, v === 'all' ? RETURN_FILTER_LABEL[v] : `${RETURN_FILTER_LABEL[v]} (${paymentCounts.returns[v]})`] as [ReturnFilter, string])}
                                value={returnFilter} onPick={setReturnFilter} />
                        </BillExportFilters>
                        {(advancedActive || payFilter !== 'all') && (
                            <div style={{ marginTop: '0.75rem', display: 'flex', gap: '1.25rem', flexWrap: 'wrap', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                                <span><strong style={{ color: 'var(--text-primary)' }}>{filtered.length}</strong> invoice{filtered.length !== 1 ? 's' : ''} · {periodLabel(billFilters)}</span>
                                <span>Invoice taxable <strong style={{ color: 'var(--text-primary)' }}>₹{filteredTotals.taxable.toLocaleString('en-IN')}</strong></span>
                                <span>Invoice GST <strong style={{ color: 'var(--text-primary)' }}>₹{filteredTotals.tax.toLocaleString('en-IN')}</strong></span>
                                {filteredTotals.returned > 0 && <span>Returns <strong style={{ color: 'var(--text-primary)' }}>₹{filteredTotals.returned.toLocaleString('en-IN')}</strong></span>}
                                <span>Net sales <strong style={{ color: 'var(--text-primary)' }}>₹{filteredTotals.total.toLocaleString('en-IN')}</strong></span>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Bulk quick-action bar — hidden in sales view-only mode */}
            {!isViewOnly && selectedIds.size > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', padding: '0.7rem 1rem', marginBottom: '1rem', background: 'var(--primary-light)', borderRadius: '10px', boxShadow: '0 2px 8px rgba(0,0,0,0.12)' }}>
                    <CheckSquare size={16} color="#fff" />
                    <span style={{ color: '#fff', fontWeight: 700, fontSize: '0.88rem' }}>{selectedIds.size} selected</span>
                    <button onClick={selectAllFiltered} style={pillBtn}>Select all ({filtered.length})</button>
                    <button onClick={clearSelection} style={pillBtn}><X size={12} /> Clear</button>

                    <div style={{ width: '1px', height: '22px', background: 'rgba(255,255,255,0.4)', margin: '0 0.25rem' }} />

                    {/* Payment status */}
                    <button disabled={working} onClick={() => bulkPayment('Paid')} style={actBtn('#10b981')}><BadgeCheck size={14} /> Mark Paid</button>
                    <button disabled={working} onClick={() => bulkPayment('Pending')} style={actBtn('#d97706')}>Mark Pending</button>

                    {/* Order status */}
                    <select disabled={working} value="" onChange={e => bulkOrderStatus(e.target.value)} style={ctrl} title="Set order status">
                        <option value="">Set status…</option>
                        {ORDER_STATUSES.map(s => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
                    </select>

                    {/* Payment mode */}
                    <select disabled={working} value="" onChange={e => bulkPaymentMode(e.target.value)} style={ctrl} title="Set payment mode">
                        <option value="">Payment mode…</option>
                        {PAYMENT_MODES.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>

                    {/* Dates */}
                    <label style={dateLabel} title="Set invoice date">
                        <CalendarDays size={13} /> Inv
                        <input type="date" disabled={working} onChange={e => bulkInvoiceDate(e.target.value)} style={dateInput} />
                    </label>
                    <label style={dateLabel} title="Set due date">
                        <Clock size={13} /> Due
                        <input type="date" disabled={working} onChange={e => bulkDueDate(e.target.value)} style={dateInput} />
                    </label>

                    {/* Delete selected */}
                    <button disabled={working} onClick={() => setShowBulkDelete(true)} style={{ ...actBtn('#ef4444'), marginLeft: 'auto' }}><Trash2 size={14} /> Delete</button>
                    {working && <Loader2 size={16} className="animate-spin" color="#fff" />}
                </div>
            )}

            {/* Table */}
            {loading ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                    <Loader2 size={40} className="animate-spin" style={{ margin: '0 auto 1rem', opacity: 0.5 }} />
                    Loading invoices…
                </div>
            ) : filtered.length === 0 ? (
                <div className="glass-panel" style={{ textAlign: 'center', padding: '4rem 2rem', color: 'var(--text-secondary)' }}>
                    <FileText size={48} color="var(--surface-border)" style={{ margin: '0 auto 1rem', display: 'block' }} />
                    <h3>No B2B invoices found</h3>
                    <p>{anyFilterActive ? 'Try clearing the filters.' : 'Create a B2B GST invoice to see it here.'}</p>
                    {anyFilterActive && invoices.length > 0 && (
                        <button type="button" className="btn btn-secondary" onClick={clearAllFilters} style={{ marginTop: '0.5rem' }}>Clear all filters</button>
                    )}
                </div>
            ) : (
                <div className="glass-panel" style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', whiteSpace: 'nowrap' }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid var(--surface-border)', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                                {!isViewOnly && (
                                    <th style={{ padding: '0.85rem 1rem', width: '40px' }}>
                                        <input type="checkbox" aria-label="Select all"
                                            checked={filtered.length > 0 && filtered.every(o => selectedIds.has(o.id))}
                                            onChange={e => (e.target.checked ? selectAllFiltered() : clearSelection())}
                                            style={{ cursor: 'pointer' }} />
                                    </th>
                                )}
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Invoice Date</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Invoice No</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Customer</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>GSTIN</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'right' }}>Net Sales</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'right' }}>Applied</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'right' }}>Outstanding</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Payment</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Tracking</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'center' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.map(o => {
                                const f = fig(o);
                                const out = f.outstanding;
                                const sel = selectedIds.has(o.id);
                                const restBg = sel ? 'rgba(99,179,237,0.10)' : 'transparent';
                                return (
                                    <tr key={o.id}
                                        style={{ borderBottom: '1px solid var(--surface-border)', transition: 'background-color 0.2s', backgroundColor: restBg }}
                                        onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'var(--surface-raised)'}
                                        onMouseOut={(e) => e.currentTarget.style.backgroundColor = restBg}
                                    >
                                        {!isViewOnly && (
                                            <td style={{ padding: '0.85rem 1rem' }}>
                                                <input type="checkbox" aria-label={`Select ${o.orderNumber || o.id}`}
                                                    checked={sel} onChange={() => toggleSelect(o.id)} style={{ cursor: 'pointer' }} />
                                            </td>
                                        )}
                                        <td style={{ padding: '0.85rem 1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }} title={enteredStr(o)}>{dateStr(o)}</td>
                                        <td style={{ padding: '0.85rem 1rem', fontWeight: 700, color: 'var(--primary-light)' }}>
                                            {o.orderNumber || o.id.slice(-8).toUpperCase()}
                                            {f.returnState !== 'none' && (
                                                <span title={`Returned ₹${f.returned.toLocaleString('en-IN')}${f.creditNotes ? ` · ${f.creditNotes} credit note${f.creditNotes === 1 ? '' : 's'}` : ''}`}
                                                    style={{ display: 'block', width: 'fit-content', marginTop: '0.25rem', fontSize: '0.68rem', padding: '1px 8px', borderRadius: '99px', background: 'rgba(245,158,11,0.15)', color: '#f59e0b', fontWeight: 700 }}>
                                                    {RETURN_STATE_LABEL[f.returnState]}{f.creditNotes > 1 ? ` · ${f.creditNotes}` : ''}
                                                </span>
                                            )}
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem' }}>
                                            {o.retailerId ? (
                                                <button
                                                    onClick={() => navigate(`/worklist/${o.retailerId}`)}
                                                    title="Open customer worklist"
                                                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary-light)', fontWeight: 600, fontSize: '0.9rem', fontFamily: 'inherit', padding: 0, textDecoration: 'underline', textUnderlineOffset: '2px' }}>
                                                    {o.retailerName || '—'} <ExternalLink size={13} />
                                                </button>
                                            ) : (
                                                <span style={{ color: 'var(--text-secondary)' }}>{o.retailerName || 'Walk-in'}</span>
                                            )}
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem', fontSize: '0.78rem', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                                            {(() => {
                                                const g = gstinOf(o);
                                                if (!g.gstin) return <span style={{ color: 'var(--text-tertiary)', fontFamily: 'inherit' }}>—</span>;
                                                const ok = gstinStatus(g.gstin) === 'valid';
                                                return (
                                                    <span title={!ok ? 'GSTIN format looks wrong — fix it on the invoice or customer profile' : g.fromProfile ? 'Not on this invoice — taken from the customer profile' : undefined}
                                                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', color: ok ? 'var(--text-primary)' : '#ef4444' }}>
                                                        {!ok && <AlertTriangle size={12} />}{g.gstin}
                                                        {g.fromProfile && <span style={{ fontSize: '0.62rem', fontWeight: 700, color: 'var(--text-tertiary)', fontFamily: 'inherit' }}>PROFILE</span>}
                                                    </span>
                                                );
                                            })()}
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem', textAlign: 'right', fontWeight: 700, color: 'var(--text-primary)' }}>
                                            {inr(f.net)}
                                            {f.returnState !== 'none' && (
                                                <small title="Invoice amount − returned (credit notes)" style={{ display: 'block', fontWeight: 500, color: 'var(--text-secondary)' }}>
                                                    {inr(f.billed)} − {inr(f.returned)}
                                                </small>
                                            )}
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem', textAlign: 'right', color: '#10b981' }}>
                                            {inr(f.applied)}
                                            {f.excessPaid > 0 && (
                                                <small title="Paid beyond this invoice's net value after returns. It stays a credit on the retailer's account; it is not a refund."
                                                    style={{ display: 'block', color: '#38bdf8', fontWeight: 600 }}>
                                                    +{inr(f.excessPaid)} credit
                                                </small>
                                            )}
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem', textAlign: 'right' }}>
                                            <span style={{ fontWeight: 700, color: out > 0 ? '#ef4444' : 'var(--text-tertiary)' }}>₹{out.toLocaleString('en-IN')}</span>
                                            {isOverdue(o) && (
                                                <div style={{ fontSize: '0.65rem', color: '#ef4444', fontWeight: 700 }}>OVERDUE</div>
                                            )}
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem' }}>
                                            <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '0.2rem 0.6rem', borderRadius: '8px', background: out <= 0 ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.08)', color: out <= 0 ? '#10b981' : '#ef4444', border: `1px solid ${out <= 0 ? 'rgba(16,185,129,0.25)' : 'rgba(239,68,68,0.25)'}` }}>
                                                {f.payment}
                                            </span>
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem' }}>
                                            <TrackingBadge status={o.status} />
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem', textAlign: 'center' }}>
                                            <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                                                <button
                                                    onClick={() => tenantId && printB2BInvoice(o.id, tenantId)}
                                                    title="Print invoice"
                                                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.3rem 0.75rem', background: 'rgba(16,185,129,0.1)', color: '#10b981', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '8px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, fontFamily: 'inherit' }}>
                                                    <Printer size={13} /> Print
                                                </button>
                                                {!isSales && (
                                                    <button
                                                        onClick={() => navigate(`/b2b-invoice?orderId=${o.id}${o.retailerId ? `&retailerId=${o.retailerId}` : ''}`)}
                                                        title={isOrderLocked(o) ? 'Order locked — view only until Delivered or manually unlocked' : 'View / Edit invoice'}
                                                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.3rem 0.75rem', background: isOrderLocked(o) ? 'rgba(245,158,11,0.1)' : 'rgba(99,102,241,0.1)', color: isOrderLocked(o) ? '#f59e0b' : '#818cf8', border: `1px solid ${isOrderLocked(o) ? 'rgba(245,158,11,0.25)' : 'rgba(99,102,241,0.25)'}`, borderRadius: '8px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, fontFamily: 'inherit' }}>
                                                        {isOrderLocked(o) ? <><Lock size={13} /> View</> : <><FileText size={13} /> Edit</>}
                                                    </button>
                                                )}
                                                {/* Return and Credit Note are raised from POS Billing → Order History. */}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {/* Bulk delete confirmation */}
            {showBulkDelete && (
                <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '1rem' }}
                    onClick={() => setShowBulkDelete(false)}>
                    <div style={{ background: 'var(--surface-raised)', borderRadius: '20px', padding: '2rem', maxWidth: '400px', width: '100%', textAlign: 'center', border: '1px solid var(--surface-border)' }}
                        onClick={e => e.stopPropagation()}>
                        <Trash2 size={40} style={{ color: '#f87171', margin: '0 auto 1rem', display: 'block' }} />
                        <h2 style={{ margin: '0 0 0.5rem', color: 'var(--text-primary)' }}>Delete {selectedIds.size} invoice{selectedIds.size !== 1 ? 's' : ''}?</h2>
                        <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', fontSize: '0.9rem' }}>
                            This permanently deletes the selected B2B invoices. This action cannot be undone.
                        </p>
                        <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
                            <button onClick={() => setShowBulkDelete(false)} className="btn btn-secondary">Cancel</button>
                            <button onClick={bulkDelete} disabled={working} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.6rem 1.4rem', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '10px', cursor: 'pointer', fontWeight: 700, fontFamily: 'inherit', fontSize: '0.9rem' }}>
                                {working ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                                Yes, Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
