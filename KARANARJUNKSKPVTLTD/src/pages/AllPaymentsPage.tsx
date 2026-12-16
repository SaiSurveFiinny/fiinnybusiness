import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { getTenantCollection } from '../utils/tenantPath';
import { fmtINR } from '../utils/gstCalculator';
import { type FinancialPeriod, FINANCIAL_PERIOD_LABELS, getFinancialDateRange } from '../utils/financialPeriod';
import { downloadPayments, formatPaymentDate as fmtDate, type PaymentExportFormat } from '../utils/paymentsExport';
import { Seg, PartyPicker, FilterLabel, type PartyOption } from '../components/BillExportFilters';
import { type GstFilter, normalizeGstin, gstinStatus, partyKey, formatIsoDate } from '../utils/billFilters';
import {
    type PaymentStatus, type PaymentFilterState, type PaymentFacet,
    paymentInvoiceIds, resolveBuyerGstin, paymentMatches, selectInvoicesForPayments,
} from '../utils/paymentInvoiceExport';
import { exportBillsZip } from '../utils/caExport';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { logAudit } from '../utils/auditLog';
import {
    Wallet, Search, ArrowUpDown, ExternalLink, Loader2, Download, CreditCard,
    ChevronDown, FileText, FileSpreadsheet, FileType,
    SlidersHorizontal, CalendarDays, Users, BadgeCheck, RotateCcw, X,
} from 'lucide-react';

const EXPORT_OPTIONS: { format: PaymentExportFormat; label: string; Icon: typeof FileText }[] = [
    { format: 'pdf',   label: 'Export as PDF',   Icon: FileText },
    { format: 'excel', label: 'Export as Excel', Icon: FileSpreadsheet },
    { format: 'csv',   label: 'Export as CSV',   Icon: FileType },
];

// ─── Types ────────────────────────────────────────────────────────────────────

// Firestore docs are loosely typed; invoice docs are passed through to the PDF renderer as-is.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;

/** Global payment row — joins a payment doc with its retailer and (optional) invoice. */
interface PaymentRow {
    id: string;
    retailerId: string;
    retailerName: string;
    mobileNumber: string;     // '' when the retailer has no number on file
    paymentDate: string;      // yyyy-mm-dd (falls back to createdAt millis→date)
    paymentAmount: number;
    invoiceNumber: string;    // '—' when the payment is not linked to an invoice
    invoiceAmount: number | null;
    outstandingAmount: number | null;
    status: PaymentStatus;
    paymentMethod: string;
    reference: string;        // transaction ref / notes
    /** Linked invoice's GSTIN (else the retailer profile's) — drives the GSTIN filter. */
    gstin: string;
    /** Every sales order this payment points at (orderId + linkedOrderIds) — drives the PDF ZIP. */
    linkedInvoiceIds: string[];
}

type SortDir = 'asc' | 'desc';

const amountOfSO = (so: { grandTotal?: number; netAmount?: number; totalAmount?: number }) =>
    Number(so.grandTotal ?? so.netAmount ?? so.totalAmount ?? 0);

const STATUS_STYLE: Record<PaymentRow['status'], { bg: string; color: string; border: string }> = {
    Paid:        { bg: 'rgba(16,185,129,0.10)', color: '#10b981', border: 'rgba(16,185,129,0.25)' },
    Partial:     { bg: 'rgba(245,158,11,0.10)', color: '#f59e0b', border: 'rgba(245,158,11,0.25)' },
    Outstanding: { bg: 'rgba(239,68,68,0.08)',  color: '#ef4444', border: 'rgba(239,68,68,0.25)' },
    Unlinked:    { bg: 'rgba(148,163,184,0.10)', color: 'var(--text-tertiary)', border: 'var(--surface-border)' },
};

const STATUSES: PaymentStatus[] = ['Paid', 'Partial', 'Outstanding', 'Unlinked'];
const GST_OPTS: [GstFilter, string][] = [['all', 'All'], ['with', 'With GSTIN'], ['without', 'No GSTIN']];

// Same compact sizing as the Invoices filter panel.
const filterRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' };
const dateInput: React.CSSProperties = { height: '32px', padding: '0 0.5rem', fontSize: '0.82rem', width: 'auto', margin: 0 };

// ─── Component ──────────────────────────────────────────────────────────────────

export default function AllPaymentsPage() {
    const { tenantId, userRole, assignedRetailers, assignedDistricts, currentUser, userName } = useAuth();
    const navigate = useNavigate();
    const canExportPdfs = userRole !== 'retailer'; // same gate as the B2B Invoices PDF export

    const [rows, setRows] = useState<PaymentRow[]>([]);
    const [loading, setLoading] = useState(true);
    // Sales-order docs already read for the table, kept for the PDF ZIP (no extra reads),
    // and each retailer's profile GSTIN for invoices raised without one.
    const [invoicesById, setInvoicesById] = useState<Map<string, AnyRec>>(new Map());
    const [profileGstin, setProfileGstin] = useState<Map<string, string>>(new Map());

    // Filters
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | PaymentRow['status']>('all');
    const [methodFilter, setMethodFilter] = useState('all');
    const [parties, setParties] = useState<string[]>([]);
    const [gstFilter, setGstFilter] = useState<GstFilter>('all');
    const [sortDir, setSortDir] = useState<SortDir>('desc'); // newest payments first
    const [showFilters, setShowFilters] = useState(true);

    // Date period filter (primary filter = payment date)
    const [period, setPeriod] = useState<FinancialPeriod>('all');
    const [customFrom, setCustomFrom] = useState('');
    const [customTo, setCustomTo] = useState('');

    useEffect(() => {
        const load = async () => {
            if (!tenantId) return;
            setLoading(true);
            try {
                const [retailersSnap, salesOrdersSnap] = await Promise.all([
                    getDocs(getTenantCollection(db, tenantId, 'retailers')),
                    getDocs(getTenantCollection(db, tenantId, 'salesOrders')),
                ]);

                // Retailer id → { name, mobile, district, gstin } — excludes POS walk-in customers.
                const retailerMap = new Map<string, { name: string; mobile: string; district: string; gstin: string }>();
                retailersSnap.docs.forEach(d => {
                    const r = d.data() as { name?: string; number?: string | number; phone?: string | number; district?: string; channel?: string; gstin?: string };
                    if (r.channel === 'pos') return;
                    // `number` is the retailer's contact field; `phone` covers older records.
                    const mobile = String(r.number || r.phone || '').trim();
                    retailerMap.set(d.id, { name: r.name || '—', mobile, district: r.district || '', gstin: normalizeGstin(r.gstin) });
                });

                // Sales order id → invoice fields, for invoice number / amount / outstanding.
                type SOEntry = { orderNumber?: string; invoiceNumber?: string; grandTotal?: number; netAmount?: number; totalAmount?: number; amountPaid?: number; paymentStatus?: string; buyerGstin?: string };
                const soMap = new Map<string, SOEntry>();
                salesOrdersSnap.docs.forEach(d => soMap.set(d.id, d.data() as SOEntry));

                // Which retailers is this user allowed to see? (mirrors WorklistPage/PartnersTab)
                const allowedRetailerIds = new Set<string>();
                if (userRole === 'sales' || userRole === 'retailer') {
                    const districts = new Set(assignedDistricts.map(dd => dd.toLowerCase()));
                    retailerMap.forEach((r, rId) => {
                        if (assignedRetailers.includes(rId) || (userRole === 'sales' && districts.has(r.district.toLowerCase()))) {
                            allowedRetailerIds.add(rId);
                        }
                    });
                }
                const canSeeAll = userRole !== 'sales' && userRole !== 'retailer';

                // Fetch payments per-retailer — naturally scoped to this tenant.
                // getTenantCollection routes master→root, others→/tenants/{id}/..., so
                // no cross-tenant reads are possible and no path parsing is needed.
                const b2bRetailerIds = Array.from(retailerMap.keys());
                const pmtSnaps = await Promise.all(
                    b2bRetailerIds.map(rId => getDocs(getTenantCollection(db, tenantId, 'retailers', rId, 'payments')))
                );

                const built: PaymentRow[] = [];
                pmtSnaps.forEach((snap, idx) => {
                    const rId = b2bRetailerIds[idx];
                    const retailer = retailerMap.get(rId)!;
                    if (!canSeeAll && !allowedRetailerIds.has(rId)) return;

                    snap.docs.forEach(pdoc => {
                    const p = pdoc.data() as {
                        amount?: number; paymentDate?: string; paymentMethod?: string;
                        orderId?: string; orderNumber?: string; linkedOrderIds?: string[];
                        paymentId?: string; notes?: string;
                        accountDetails?: { transactionRef?: string; accountName?: string };
                        createdAt?: { toDate?: () => Date };
                    };

                    // Payment date — prefer explicit paymentDate, else createdAt.
                    let paymentDate = p.paymentDate || '';
                    if (!paymentDate && p.createdAt?.toDate) {
                        paymentDate = p.createdAt.toDate().toISOString().slice(0, 10);
                    }

                    // Resolve the linked invoice (if any).
                    const linkedId = p.orderId || p.linkedOrderIds?.[0];
                    const so = linkedId ? soMap.get(linkedId) : undefined;
                    const invoiceNumber = p.orderNumber || so?.orderNumber || so?.invoiceNumber || '—';

                    let invoiceAmount: number | null = null;
                    let outstandingAmount: number | null = null;
                    let status: PaymentRow['status'] = 'Unlinked';
                    if (so) {
                        invoiceAmount = amountOfSO(so);
                        const paid = Number(so.amountPaid ?? 0);
                        outstandingAmount = Math.max(0, invoiceAmount - paid);
                        if (String(so.paymentStatus).toLowerCase() === 'paid' || outstandingAmount <= 0) status = 'Paid';
                        else if (paid > 0) status = 'Partial';
                        else status = 'Outstanding';
                    }

                    built.push({
                        id: pdoc.id,
                        retailerId: rId,
                        retailerName: retailer.name,
                        mobileNumber: retailer.mobile,
                        paymentDate,
                        paymentAmount: Number(p.amount ?? 0),
                        invoiceNumber,
                        invoiceAmount,
                        outstandingAmount,
                        status,
                        paymentMethod: p.paymentMethod || '—',
                        reference: p.accountDetails?.transactionRef || p.notes || '',
                        gstin: so ? resolveBuyerGstin(so.buyerGstin, retailer.gstin).gstin : retailer.gstin,
                        linkedInvoiceIds: paymentInvoiceIds(p),
                    });
                    }); // end snap.docs.forEach
                }); // end pmtSnaps.forEach

                const gstins = new Map<string, string>();
                retailerMap.forEach((r, rId) => { if (r.gstin) gstins.set(rId, r.gstin); });

                setRows(built);
                setInvoicesById(soMap as Map<string, AnyRec>);
                setProfileGstin(gstins);
            } finally {
                setLoading(false);
            }
        };
        load();
    }, [tenantId, userRole, assignedRetailers, assignedDistricts]);

    // Distinct payment methods for the method filter.
    const methods = useMemo(() => {
        const s = new Set<string>();
        rows.forEach(r => { if (r.paymentMethod && r.paymentMethod !== '—') s.add(r.paymentMethod); });
        return Array.from(s).sort();
    }, [rows]);

    // Shop owners with a payment on record, grouped like the Invoices page (case/space-insensitive).
    const partyOptions = useMemo<PartyOption[]>(() => {
        const m = new Map<string, PartyOption>();
        rows.forEach(r => {
            const k = partyKey(r.retailerName);
            const cur = m.get(k);
            if (cur) cur.count++; else m.set(k, { key: k, label: r.retailerName.trim(), count: 1 });
        });
        return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
    }, [rows]);

    const dateRange = useMemo(
        () => getFinancialDateRange(period, customFrom, customTo),
        [period, customFrom, customTo],
    );

    const filterState = useMemo<PaymentFilterState>(() => ({
        range: dateRange, parties, gst: gstFilter, status: statusFilter, method: methodFilter, search,
    }), [dateRange, parties, gstFilter, statusFilter, methodFilter, search]);

    const filtered = useMemo(() => {
        return rows
            .filter(r => paymentMatches(r, filterState))
            .sort((a, b) => {
                const cmp = (a.paymentDate || '').localeCompare(b.paymentDate || '');
                return sortDir === 'asc' ? cmp : -cmp;
            });
    }, [rows, filterState, sortDir]);

    // Option counts: each facet counts against every *other* active filter.
    const facetCounts = useMemo(() => {
        const base = (ignore: PaymentFacet) => rows.filter(r => paymentMatches(r, filterState, [ignore]));
        const gstBase = base('gst');
        const withG = gstBase.filter(r => gstinStatus(r.gstin) === 'valid').length;
        const status = Object.fromEntries(STATUSES.map(s => [s, 0])) as Record<PaymentStatus, number>;
        base('status').forEach(r => { status[r.status]++; });
        const method = new Map<string, number>();
        base('method').forEach(r => method.set(r.paymentMethod, (method.get(r.paymentMethod) ?? 0) + 1));
        return { gst: { with: withG, without: gstBase.length - withG }, status, method };
    }, [rows, filterState]);

    const filtersActive = period !== 'all' || parties.length > 0 || gstFilter !== 'all' || statusFilter !== 'all' || methodFilter !== 'all';
    const resetFilters = () => {
        setPeriod('all'); setCustomFrom(''); setCustomTo('');
        setParties([]); setGstFilter('all'); setStatusFilter('all'); setMethodFilter('all');
        setSearch('');
    };

    const periodText = useMemo(() => {
        if (!dateRange) return 'All Time';
        if (period === 'custom') return `${formatIsoDate(dateRange[0])} to ${formatIsoDate(dateRange[1])}`;
        return FINANCIAL_PERIOD_LABELS.find(([p]) => p === period)?.[1] ?? 'All Time';
    }, [period, dateRange]);

    const totalReceived = useMemo(() => filtered.reduce((s, r) => s + r.paymentAmount, 0), [filtered]);

    // Unique invoices behind the payments on screen — what the PDF ZIP will contain.
    const invoiceSelection = useMemo(() => selectInvoicesForPayments(filtered, invoicesById), [filtered, invoicesById]);

    // ── Export (PDF / Excel / CSV) ──
    const [exportMenuOpen, setExportMenuOpen] = useState(false);
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false); // blocks a second click before React re-renders
    const exportMenuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!exportMenuOpen) return;
        const onPointerDown = (e: MouseEvent) => {
            if (!exportMenuRef.current?.contains(e.target as Node)) setExportMenuOpen(false);
        };
        const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setExportMenuOpen(false); };
        document.addEventListener('mousedown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [exportMenuOpen]);

    const runExport = async (format: PaymentExportFormat) => {
        setExportMenuOpen(false);
        if (exportingRef.current || filtered.length === 0) return;
        exportingRef.current = true;
        setExporting(true);
        try {
            await new Promise(resolve => setTimeout(resolve, 0)); // let the spinner paint
            await downloadPayments(format, filtered, totalReceived);
        } catch (e) {
            console.error('Payment export failed', e);
            alert('Export failed. Please try again.');
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };

    // ── Export invoice PDFs (ZIP) — same renderer and ZIP as Worklist → Invoices ──
    const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null);
    const zipRunningRef = useRef(false);

    const exportInvoicePdfs = async () => {
        if (!tenantId || zipRunningRef.current || filtered.length === 0) return;
        const sel = invoiceSelection;
        // Invoice GSTIN, else the customer profile's — exactly what the Invoices export prints.
        const bills = sel.bills.map(o => ({ ...o, buyerGstin: resolveBuyerGstin(o.buyerGstin, o.retailerId ? profileGstin.get(o.retailerId) : '').gstin }));
        const notes = [
            sel.unlinkedPayments ? `${sel.unlinkedPayments} payment(s) are not linked to any invoice.` : '',
            sel.cancelled ? `${sel.cancelled} cancelled / deleted invoice(s) were left out.` : '',
            sel.notGstInvoice ? `${sel.notGstInvoice} linked order(s) are not B2B GST invoices, so have no invoice PDF.` : '',
            sel.missing.length ? `Linked invoice not found for: ${sel.missing.join(', ')}` : '',
        ].filter(Boolean);

        if (bills.length === 0) {
            alert(`No invoice PDFs to export for the ${filtered.length} payment(s) shown.${notes.length ? `\n\n${notes.join('\n')}` : ''}`);
            return;
        }
        if (bills.length > 300 && !confirm(`Export ${bills.length} invoices as PDFs? This can take a minute.`)) return;

        zipRunningRef.current = true;
        setZipProgress({ done: 0, total: bills.length });
        try {
            const branding = await fetchInvoiceBranding(tenantId);
            const res = await exportBillsZip({
                kind: 'sales', bills, branding,
                periodLabel: `Payments · ${periodText}`,
                periodSlug: dateRange ? `payments_${dateRange[0]}_to_${dateRange[1]}` : 'payments_all',
                onProgress: (done, total) => setZipProgress({ done, total }),
            });
            logAudit({ db, tenantId, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown', module: 'Worklist', action: 'Export', entityName: `${res.count} B2B invoice(s)`, description: `Exported ${res.count} invoice PDFs (ZIP) from ${filtered.length} payment(s) · ${periodText}` });
            if (res.failed.length) notes.push(`Could not create PDF for: ${res.failed.join(', ')}`);
            if (notes.length) alert(`Downloaded ${res.fileName}\n\n${notes.join('\n')}`);
        } catch (e) {
            console.error('Invoice PDF export failed', e);
            alert('Export failed. Please try again.');
        } finally {
            zipRunningRef.current = false;
            setZipProgress(null);
        }
    };

    if (loading) {
        return (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4rem', color: 'var(--text-tertiary)', gap: '0.6rem' }}>
                <Loader2 size={20} className="animate-spin" /> Loading payments…
            </div>
        );
    }

    const zipCount = invoiceSelection.bills.length;

    return (
        <div className="animate-fade-in">
            {/* ── Header ── */}
            <h1 className="primary-gradient-text" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.35rem' }}>
                <Wallet size={28} /> All Payments
            </h1>
            <p style={{ margin: '0 0 1.25rem', color: 'var(--text-secondary)' }}>
                Every retailer / B2B payment transaction across all partners.
            </p>

            {/* ── Filter bar — same layout as Worklist → Invoices. Positioned above the
                 table panel so the Export menu isn't painted under it. ── */}
            <div className="glass-panel" style={{ position: 'relative', zIndex: 2, padding: '1rem 1.25rem', marginBottom: '1.25rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ position: 'relative', flex: '1 1 240px', minWidth: '200px' }}>
                    <Search size={16} style={{ position: 'absolute', left: '0.7rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
                    <input
                        className="input-field"
                        placeholder="Search retailer, invoice, method, reference…"
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        style={{ paddingLeft: '2.2rem', height: '38px', width: '100%', margin: 0 }}
                    />
                </div>

                <button type="button" onClick={() => setShowFilters(v => !v)} aria-expanded={showFilters}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.4rem 0.9rem', borderRadius: '20px', border: `1px solid ${showFilters || filtersActive ? 'var(--primary-light)' : 'var(--surface-border)'}`, background: filtersActive ? 'rgba(16,185,129,0.12)' : 'transparent', color: showFilters || filtersActive ? 'var(--primary-light)' : 'var(--text-secondary)', fontWeight: 600, fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                    <SlidersHorizontal size={14} /> Filters{filtersActive ? ' •' : ''}
                </button>

                <button
                    onClick={() => setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))}
                    className="btn-secondary"
                    style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', height: '38px' }}
                    title="Toggle payment-date sort order"
                >
                    <ArrowUpDown size={15} /> Date {sortDir === 'desc' ? '↓ Newest' : '↑ Oldest'}
                </button>

                <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', marginLeft: 'auto', flexWrap: 'wrap' }}>
                    <div ref={exportMenuRef} style={{ position: 'relative' }}>
                        <button
                            type="button"
                            onClick={() => setExportMenuOpen(open => !open)}
                            className="btn btn-primary"
                            style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', height: '38px', padding: '0 1rem', fontSize: '0.85rem', opacity: filtered.length === 0 ? 0.5 : 1, cursor: filtered.length === 0 ? 'not-allowed' : 'pointer' }}
                            disabled={exporting || filtered.length === 0}
                            title={filtered.length === 0 ? 'No payments to export for the current filters' : 'Export the payments shown below'}
                            aria-haspopup="menu"
                            aria-expanded={exportMenuOpen}
                        >
                            {exporting
                                ? <><Loader2 size={15} className="animate-spin" /> Exporting…</>
                                : <><Download size={15} /> Export <ChevronDown size={14} /></>}
                        </button>
                        {exportMenuOpen && filtered.length > 0 && (
                            <div role="menu" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 50, minWidth: '190px', padding: '0.35rem', background: 'var(--surface-solid)', border: '1px solid var(--surface-border)', borderRadius: '10px', boxShadow: '0 12px 34px rgba(0,0,0,0.18)' }}>
                                {EXPORT_OPTIONS.map(({ format, label, Icon }) => (
                                    <button
                                        key={format}
                                        type="button"
                                        role="menuitem"
                                        onClick={() => runExport(format)}
                                        onMouseOver={e => (e.currentTarget.style.backgroundColor = 'var(--surface-raised)')}
                                        onMouseOut={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                                        style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', width: '100%', padding: '0.55rem 0.7rem', background: 'transparent', border: 'none', borderRadius: '7px', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)', textAlign: 'left', whiteSpace: 'nowrap' }}
                                    >
                                        <Icon size={15} /> {label}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {canExportPdfs && (
                        <button type="button" className="btn btn-primary" onClick={exportInvoicePdfs}
                            disabled={!!zipProgress || filtered.length === 0}
                            title={filtered.length === 0
                                ? 'No payments for the current filters'
                                : `Download the ${zipCount} invoice${zipCount === 1 ? '' : 's'} linked to the payments shown as PDFs in one ZIP`}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', height: '38px', padding: '0 1rem', fontSize: '0.85rem', opacity: filtered.length === 0 ? 0.5 : 1, cursor: filtered.length === 0 ? 'not-allowed' : 'pointer' }}>
                            {zipProgress
                                ? <><Loader2 size={15} className="animate-spin" /> Creating PDFs {zipProgress.done}/{zipProgress.total}</>
                                : <><Download size={15} /> Export PDFs (ZIP)</>}
                        </button>
                    )}
                </div>

                {(showFilters || filtersActive) && (
                    <div style={{ flexBasis: '100%', borderTop: '1px solid var(--surface-border)', paddingTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                        {/* Period — payment date */}
                        <div style={filterRow}>
                            <FilterLabel><CalendarDays size={13} /> Period</FilterLabel>
                            <Seg options={FINANCIAL_PERIOD_LABELS} value={period} onPick={setPeriod} />
                            {period === 'custom' && (
                                <>
                                    <input type="date" className="input-field" value={customFrom} max={customTo || undefined} onChange={e => setCustomFrom(e.target.value)} style={dateInput} aria-label="From date" />
                                    <span style={{ color: 'var(--text-tertiary)', fontSize: '0.8rem' }}>to</span>
                                    <input type="date" className="input-field" value={customTo} min={customFrom || undefined} onChange={e => setCustomTo(e.target.value)} style={dateInput} aria-label="To date" />
                                    {(customFrom || customTo) && (
                                        <button type="button" title="Clear dates" onClick={() => { setCustomFrom(''); setCustomTo(''); }}
                                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)', display: 'flex', padding: 0 }}><X size={14} /></button>
                                    )}
                                    {!dateRange && <span style={{ color: 'var(--text-tertiary)', fontSize: '0.75rem' }}>Pick both dates to apply</span>}
                                </>
                            )}
                        </div>

                        {/* Shop owner + GSTIN */}
                        <div style={filterRow}>
                            <FilterLabel><Users size={13} /> Shop owner</FilterLabel>
                            <PartyPicker options={partyOptions} selected={parties} onChange={setParties} noun="Shop owner" />
                            <FilterLabel inline><BadgeCheck size={13} /> GSTIN</FilterLabel>
                            <Seg
                                options={GST_OPTS.map(([v, t]) => [v, v === 'all' ? t : `${t} (${facetCounts.gst[v]})`] as [GstFilter, string])}
                                value={gstFilter} onPick={setGstFilter} />
                        </div>

                        {/* Payment status + method */}
                        <div style={filterRow}>
                            <FilterLabel><Wallet size={13} /> Status</FilterLabel>
                            <Seg
                                options={[['all', 'All'], ...STATUSES.map(s => [s, `${s} (${facetCounts.status[s]})`])] as ['all' | PaymentStatus, string][]}
                                value={statusFilter} onPick={setStatusFilter} />
                            {methods.length > 0 && (
                                <>
                                    <FilterLabel inline><CreditCard size={13} /> Method</FilterLabel>
                                    <Seg
                                        options={[['all', 'All'], ...methods.map(m => [m, `${m} (${facetCounts.method.get(m) ?? 0})`])] as [string, string][]}
                                        value={methodFilter} onPick={setMethodFilter} />
                                </>
                            )}
                            {(filtersActive || search) && (
                                <button type="button" onClick={resetFilters}
                                    style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', background: 'none', border: 'none', color: 'var(--text-secondary)', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                                    <RotateCcw size={13} /> Reset filters
                                </button>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* ── Summary ── */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                <span><strong style={{ color: 'var(--text-primary)' }}>{filtered.length}</strong> payment{filtered.length === 1 ? '' : 's'}</span>
                <span>·</span>
                <span>Total received: <strong style={{ color: '#10b981' }}>₹{fmtINR(totalReceived)}</strong></span>
                <span>·</span>
                <span>{periodText}</span>
                {canExportPdfs && (
                    <>
                        <span>·</span>
                        <span><strong style={{ color: 'var(--text-primary)' }}>{zipCount}</strong> linked invoice{zipCount === 1 ? '' : 's'}</span>
                    </>
                )}
            </div>

            {/* ── Table ── */}
            {filtered.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '3.5rem 1rem', color: 'var(--text-tertiary)' }}>
                    <CreditCard size={40} style={{ opacity: 0.4, marginBottom: '0.75rem' }} />
                    <p style={{ margin: 0 }}>No payments match the current filters.</p>
                </div>
            ) : (
                <div className="glass-panel" style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', whiteSpace: 'nowrap' }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid var(--surface-border)', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Retailer</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Mobile Number</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Payment Date</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Invoice No</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'right' }}>Payment</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'right' }}>Invoice Amt</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600, textAlign: 'right' }}>Outstanding</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Status</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Method</th>
                                <th style={{ padding: '0.85rem 1rem', fontWeight: 600 }}>Reference</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.map(r => {
                                const st = STATUS_STYLE[r.status];
                                return (
                                    <tr key={r.id}
                                        style={{ borderBottom: '1px solid var(--surface-border)', transition: 'background-color 0.2s' }}
                                        onMouseOver={e => (e.currentTarget.style.backgroundColor = 'var(--surface-raised)')}
                                        onMouseOut={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                                    >
                                        <td style={{ padding: '0.85rem 1rem' }}>
                                            <button
                                                onClick={() => navigate(`/worklist/${r.retailerId}`)}
                                                title="Open retailer profile"
                                                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary-light)', fontWeight: 600, fontSize: '0.9rem', fontFamily: 'inherit', padding: 0, textDecoration: 'underline', textUnderlineOffset: '2px' }}>
                                                {r.retailerName} <ExternalLink size={13} />
                                            </button>
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{r.mobileNumber || '—'}</td>
                                        <td style={{ padding: '0.85rem 1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{fmtDate(r.paymentDate)}</td>
                                        <td style={{ padding: '0.85rem 1rem', fontWeight: 700, color: r.invoiceNumber === '—' ? 'var(--text-tertiary)' : 'var(--primary-light)' }}>{r.invoiceNumber}</td>
                                        <td style={{ padding: '0.85rem 1rem', textAlign: 'right', fontWeight: 700, color: '#10b981' }}>₹{fmtINR(r.paymentAmount)}</td>
                                        <td style={{ padding: '0.85rem 1rem', textAlign: 'right', color: 'var(--text-primary)' }}>{r.invoiceAmount == null ? '—' : `₹${fmtINR(r.invoiceAmount)}`}</td>
                                        <td style={{ padding: '0.85rem 1rem', textAlign: 'right', fontWeight: 700, color: (r.outstandingAmount ?? 0) > 0 ? '#ef4444' : 'var(--text-tertiary)' }}>{r.outstandingAmount == null ? '—' : `₹${fmtINR(r.outstandingAmount)}`}</td>
                                        <td style={{ padding: '0.85rem 1rem' }}>
                                            <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '0.2rem 0.6rem', borderRadius: '8px', background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{r.status}</span>
                                        </td>
                                        <td style={{ padding: '0.85rem 1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{r.paymentMethod}</td>
                                        <td style={{ padding: '0.85rem 1rem', color: 'var(--text-tertiary)', fontSize: '0.82rem', maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.reference}>{r.reference || '—'}</td>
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
