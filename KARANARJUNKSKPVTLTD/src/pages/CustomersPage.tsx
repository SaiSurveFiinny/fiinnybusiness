import { useState, useMemo, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { usePartnerPayments } from '../hooks/usePartnerPayments';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Users, Search, Phone, MapPin, ArrowUpDown, UserPlus, Store, ShoppingBag, X, CalendarDays, ArrowUp, ArrowDown,
    Download, ChevronDown, Loader2, FileText, FileSpreadsheet, FileType } from 'lucide-react';

import { useCustomerBooks } from '../hooks/useCustomerBooks';
import {
    selectCustomers, districtOptions, resolveCustomerDateRange, defaultSortDir, formatDayKey,
    type CustomerSortKey, type CustomerTypeFilter, type CustomerDatePreset, type SortDir,
} from '../utils/customerProfilesFilter';
import { downloadCustomers, type CustomerExportFormat, type CustomerExportRow } from '../utils/customerProfilesExport';

const EXPORT_OPTIONS: { format: CustomerExportFormat; labelKey: string; Icon: typeof FileText }[] = [
    { format: 'pdf', labelKey: 'customerProfiles.export_pdf', Icon: FileText },
    { format: 'excel', labelKey: 'customerProfiles.export_excel', Icon: FileSpreadsheet },
    { format: 'csv', labelKey: 'customerProfiles.export_csv', Icon: FileType },
];

const DATE_PRESETS: { key: CustomerDatePreset; labelKey: string; en: string }[] = [
    { key: 'all', labelKey: 'customerProfiles.period_all', en: 'All Time' },
    { key: 'today', labelKey: 'customerProfiles.period_today', en: 'Today' },
    { key: 'yesterday', labelKey: 'customerProfiles.period_yesterday', en: 'Yesterday' },
    { key: 'last7', labelKey: 'customerProfiles.period_last7', en: 'Last 7 Days' },
    { key: 'last30', labelKey: 'customerProfiles.period_last30', en: 'Last 30 Days' },
    { key: 'custom', labelKey: 'customerProfiles.period_custom', en: 'Custom Range' },
];

const SORT_OPTIONS: { key: CustomerSortKey; labelKey: string; en: string }[] = [
    { key: 'lastOrder', labelKey: 'customerProfiles.sort_last_purchase', en: 'Last Purchase' },
    { key: 'name', labelKey: 'customerProfiles.sort_name', en: 'Name' },
    { key: 'totalSales', labelKey: 'customerProfiles.sort_total_sales', en: 'Total Sales' },
    { key: 'outstanding', labelKey: 'customerProfiles.sort_outstanding', en: 'Outstanding' },
    { key: 'district', labelKey: 'customerProfiles.sort_district', en: 'District' },
];

function customerType(channel?: string): { label: string; color: string; bg: string } {
    if (channel === 'pos') return { label: 'B2C', color: '#0ea5e9', bg: 'rgba(14,165,233,0.1)' };
    return { label: 'B2B Retailer', color: '#8b5cf6', bg: 'rgba(139,92,246,0.1)' };
}

type SortKey = CustomerSortKey;

// A filter that is narrowing the list keeps the green highlight it had before.
const ACTIVE_FIELD: React.CSSProperties = { borderColor: 'var(--primary-light)', color: 'var(--primary-light)' };
const ACTIVE_TEXT: React.CSSProperties = { color: 'var(--primary-light)', fontWeight: 700 };

const fmtINR = (n: number) => {
    if (!n) return '₹0';
    if (n >= 1_00_000) return `₹${(n / 1_00_000).toFixed(2).replace(/\.?0+$/, '')}L`;
    if (n >= 1_000)    return `₹${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
};

// `fullWidth` is set when this page is embedded as a POS sub-tab, where it
// should span the full-width POS layout instead of the standalone /customers
// route's centered 1300px column. Defaults false so the standalone route is
// unchanged.
export default function CustomersPage({ fullWidth = false }: { fullWidth?: boolean } = {}) {
    const { tenantId, userRole } = useAuth();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const { showToast } = useToast();

    const { customers: all, books, unassignedDue, unassigned, loading: booksLoading, error } = useCustomerBooks(tenantId);
    const customers = useMemo(() => userRole === 'shopkeeper' ? all.filter(c => c.channel === 'pos') : all, [all, userRole]);
    const [search, setSearch]       = useState('');
    const [districtFilter, setDistrictFilter] = useState('');
    const [typeFilter, setTypeFilter] = useState<CustomerTypeFilter>('all');
    const [datePreset, setDatePreset] = useState<CustomerDatePreset>('all');
    const [customFrom, setCustomFrom] = useState('');
    const [customTo, setCustomTo]     = useState('');
    const [sortKey, setSortKey]     = useState<SortKey>('lastOrder');
    const [sortDir, setSortDir]     = useState<SortDir>('desc');

    // Export menu — always exports `filtered`: the rows shown, in table order.
    const [exportMenuOpen, setExportMenuOpen] = useState(false);
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false); // blocks a second click before React re-renders
    const exportMenuRef = useRef<HTMLDivElement>(null);

    const { payments, paymentError, paymentsLoading } = usePartnerPayments(tenantId,
        customers.filter(c => c.channel !== 'pos').map(c => c.id));
    const loading = booksLoading || paymentsLoading;
    const liveFinancials = useMemo(() => {
        const result = new Map(books);
        for (const [id, paid] of payments) {
            const book = books.get(id);
            if (book) result.set(id, { ...book, outstanding: Math.max(0, book.totalSales - paid) });
        }
        return result;
    }, [books, payments]);

    const districts = useMemo(() => districtOptions(customers), [customers]);

    const handleSort = (col: SortKey) => {
        setSortKey(prev => {
            if (prev === col) { setSortDir(d => d === 'asc' ? 'desc' : 'asc'); return col; }
            setSortDir(defaultSortDir(col));
            return col;
        });
    };
    const sortInd = (col: SortKey) => sortKey === col ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '';

    const thStyle = (col: SortKey, align: 'left' | 'right' = 'left'): React.CSSProperties => ({
        padding: '0.7rem 0.75rem', fontWeight: 600, fontSize: '0.72rem',
        textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap',
        textAlign: align, cursor: 'pointer', userSelect: 'none',
        color: sortKey === col ? 'var(--primary-light)' : 'var(--text-secondary)',
        transition: 'color 0.15s',
    });

    // Date range = "bought in period": customers with a bill dated in the range; figures stay all-time.
    const dateRange = useMemo(
        () => resolveCustomerDateRange(datePreset, customFrom, customTo),
        [datePreset, customFrom, customTo],
    );

    // The table's rows — and exactly what every export writes, in this order.
    const filtered = useMemo(() => selectCustomers(customers, liveFinancials, {
        search, type: typeFilter, district: districtFilter, range: dateRange, sortKey, sortDir,
    }), [customers, liveFinancials, search, typeFilter, districtFilter, dateRange, sortKey, sortDir]);

    const filtersActive = search.trim() !== '' || typeFilter !== 'all' || districtFilter !== '' || datePreset !== 'all';
    const resetFilters = () => {
        setSearch('');
        setTypeFilter('all');
        setDistrictFilter('');
        setDatePreset('all');
        setCustomFrom('');
        setCustomTo('');
    };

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

    /** Active filters in English, for the PDF heading (the PDF itself is English). */
    const filterSummary = () => {
        const parts: string[] = [];
        if (dateRange) {
            const preset = DATE_PRESETS.find(p => p.key === datePreset)?.en ?? '';
            const from = dateRange.from === '0000-01-01' ? '…' : formatDayKey(dateRange.from);
            const to = dateRange.to === '9999-12-31' ? '…' : formatDayKey(dateRange.to);
            parts.push(`Bought in ${preset} (${from} to ${to})`);
        }
        if (typeFilter !== 'all') parts.push(`Type: ${typeFilter === 'pos' ? 'Walk-in (B2C)' : 'B2B Retailers'}`);
        if (districtFilter) parts.push(`District: ${districtFilter}`);
        if (search.trim()) parts.push(`Search: "${search.trim()}"`);
        parts.push(`Sorted by ${SORT_OPTIONS.find(o => o.key === sortKey)?.en ?? sortKey} (${sortDir === 'asc' ? 'ascending' : 'descending'})`);
        return parts.join(' · ');
    };

    async function runExport(format: CustomerExportFormat) {
        setExportMenuOpen(false);
        if (exportingRef.current) return;
        if (filtered.length === 0) { showToast(t('customerProfiles.export_none'), 'error'); return; }
        exportingRef.current = true;
        setExporting(true);
        try {
            await new Promise(resolve => setTimeout(resolve, 0)); // let the spinner paint
            const rows: CustomerExportRow[] = filtered.map(c => {
                const fin = liveFinancials.get(c.id);
                return {
                    name: c.name || '',
                    type: customerType(c.channel).label,
                    phone: c.number || '',
                    village: c.atPost || '',
                    taluka: c.taluka || '',
                    district: c.district || '',
                    outstanding: fin?.outstanding ?? 0,
                    lastPurchase: fin?.lastOrder ?? '',
                    totalSales: fin?.totalSales ?? 0,
                };
            });
            await downloadCustomers(format, rows, { filters: filterSummary() });
        } catch (e) {
            console.error('Customer Profiles export failed', e);
            showToast(t('customerProfiles.export_failed'), 'error');
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    }

    const totals = useMemo(() => ({
        sales:        customers.reduce((s, c) => s + (liveFinancials.get(c.id)?.totalSales ?? 0), 0),
        outstanding:  customers.reduce((s, c) => s + (liveFinancials.get(c.id)?.outstanding ?? 0), 0),
        walkin:       customers.filter(c => c.channel === 'pos').length,
        b2b:          customers.filter(c => c.channel !== 'pos').length,
    }), [customers, liveFinancials]);

    if (userRole !== 'admin' && userRole !== 'analyst' && userRole !== 'shopkeeper') {
        return <div style={{ padding: '4rem', textAlign: 'center', color: 'var(--danger)' }}>Access restricted.</div>;
    }

    if (error || paymentError) return <p role="alert">Could not load customer balances. Please retry.</p>;

    return (
        <div className="animate-fade-in" style={{ maxWidth: fullWidth ? 'none' : '1300px', margin: '0 auto' }}>

            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '1.75rem', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                    <h1 className="primary-gradient-text" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.35rem' }}>
                        <Users size={28} /> Customer Profiles
                    </h1>
                    <p style={{ color: 'var(--text-secondary)' }}>Retailers and counter customers · POS sales after returns.</p>
                </div>
                <button className="btn btn-primary" onClick={() => navigate('/pos')} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <UserPlus size={16} /> New Bill
                </button>
            </div>

            {!loading && unassigned.length > 0 && (
                <details className="glass-panel" style={{ padding: '1rem', marginBottom: '1rem' }}>
                    <summary style={{ cursor: 'pointer' }}>
                        {unassigned.length} open POS bills without a unique customer match · ₹{unassignedDue.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                    </summary>
                    <p>These bills count toward receivables and are excluded from the profile totals below.</p>
                    <div style={{ maxHeight: 280, overflow: 'auto' }}>
                        <table style={{ width: '100%', textAlign: 'left' }}>
                            <thead><tr><th>Bill</th><th>Date</th><th>Name on bill</th><th>Due</th></tr></thead>
                            <tbody>{unassigned.map(o => <tr key={o.id}>
                                <td>{o.orderNumber || o.id}</td><td>{o.invoiceDate || 'Undated'}</td>
                                <td>{o.retailerName || o.customerName || 'Walk-in'}</td>
                                <td>₹{o.outstanding.toLocaleString('en-IN')}</td>
                            </tr>)}</tbody>
                        </table>
                    </div>
                </details>
            )}
            {/* Summary KPI strip */}
            {!loading && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
                    {[
                        { label: 'Total Customers', value: String(customers.length), color: '#0ea5e9', Icon: Users },
                        { label: 'Walk-in Customers', value: String(totals.walkin), color: '#0ea5e9', Icon: ShoppingBag },
                        { label: 'B2B Retailers', value: String(totals.b2b), color: '#8b5cf6', Icon: Store },
                        { label: 'Total Sales', value: fmtINR(totals.sales), color: '#10b981', Icon: Users },
                        { label: 'Outstanding', value: fmtINR(totals.outstanding), color: totals.outstanding > 0 ? '#ef4444' : '#10b981', Icon: Users },
                    ].map(k => (
                        <div key={k.label} className="glass-panel" style={{ padding: '1rem 1.25rem', borderLeft: `4px solid ${k.color}`, background: `${k.color}11` }}>
                            <p style={{ color: 'var(--text-secondary)', fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.2rem' }}>{k.label}</p>
                            <h2 style={{ margin: 0, fontWeight: 800, fontSize: '1.45rem', color: k.color }}>{k.value}</h2>
                        </div>
                    ))}
                </div>
            )}

            {/* Search, filters, count and export — same controls as POS → Sales Returns */}
            <div className="glass-panel sr-toolbar" style={{ padding: '0.85rem 1.25rem', marginBottom: '1.25rem' }}>
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <div style={{ flex: '1 1 260px', position: 'relative' }}>
                        <Search size={14} style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)', pointerEvents: 'none' }} />
                        <input type="text" placeholder={t('customerProfiles.search_ph')} className="input-field"
                            aria-label={t('customerProfiles.search_ph')}
                            style={{ paddingLeft: '2rem', paddingRight: '2.2rem', margin: 0, height: '36px', fontSize: '0.85rem' }}
                            value={search} onChange={e => setSearch(e.target.value)} />
                        {search && (
                            <button type="button" className="sr-search-clear" onClick={() => setSearch('')}
                                title={t('customerProfiles.clear_search')} aria-label={t('customerProfiles.clear_search')}>
                                <X size={15} />
                            </button>
                        )}
                    </div>
                    <span aria-live="polite" style={{ color: 'var(--text-tertiary)', fontSize: '0.82rem', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {filtered.length !== customers.length
                            ? t('customerProfiles.count_of', { count: filtered.length, total: customers.length })
                            : t('customerProfiles.count', { count: filtered.length })}
                    </span>
                    <div className="sr-export-group">
                        <div ref={exportMenuRef} className="sr-export-anchor">
                            <button type="button" className="sr-export-btn sr-export-btn--outline"
                                onClick={() => setExportMenuOpen(open => !open)}
                                disabled={exporting || loading || filtered.length === 0}
                                title={filtered.length === 0 ? t('customerProfiles.export_none') : t('customerProfiles.export_hint')}
                                aria-haspopup="menu" aria-expanded={exportMenuOpen}>
                                {exporting
                                    ? <><Loader2 size={16} className="gstreg-spin" /> {t('customerProfiles.exporting')}</>
                                    : <><Download size={16} /> {t('customerProfiles.export')} <span className="sr-export-sep" aria-hidden="true" /> <ChevronDown size={15} className="sr-export-chevron" /></>}
                            </button>
                            {exportMenuOpen && filtered.length > 0 && (
                                <div role="menu" className="sr-export-menu">
                                    <div className="sr-export-menu-head">{t('customerProfiles.count', { count: filtered.length })}</div>
                                    {EXPORT_OPTIONS.map(({ format, labelKey, Icon }) => (
                                        <button key={format} type="button" role="menuitem" className="sr-export-option" onClick={() => runExport(format)}>
                                            <span className="sr-export-option-icon" data-format={format}><Icon size={16} /></span>
                                            <span className="sr-export-option-label">{t(labelKey)}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                <div className="sr-filters">
                    {/* Shopkeepers only see walk-in customers, so the type filter has nothing to choose. */}
                    {userRole !== 'shopkeeper' && (
                        <label className="sr-field" title={t('customerProfiles.filter_type')} style={typeFilter !== 'all' ? ACTIVE_FIELD : undefined}>
                            <Users size={14} />
                            <select value={typeFilter} onChange={e => setTypeFilter(e.target.value as CustomerTypeFilter)}
                                aria-label={t('customerProfiles.filter_type')} style={typeFilter !== 'all' ? ACTIVE_TEXT : undefined}>
                                <option value="all">{t('customerProfiles.type_all')}</option>
                                <option value="b2b">{t('customerProfiles.type_b2b')}</option>
                                <option value="pos">{t('customerProfiles.type_pos')}</option>
                            </select>
                        </label>
                    )}
                    <label className="sr-field" title={t('customerProfiles.filter_district')} style={districtFilter ? ACTIVE_FIELD : undefined}>
                        <MapPin size={14} />
                        <select value={districtFilter} onChange={e => setDistrictFilter(e.target.value)}
                            aria-label={t('customerProfiles.filter_district')} style={districtFilter ? ACTIVE_TEXT : undefined}>
                            <option value="">{t('customerProfiles.district_all')}</option>
                            {districts.map(d => <option key={d} value={d}>{d}</option>)}
                        </select>
                    </label>
                    <label className="sr-field" title={t('customerProfiles.filter_date_hint')} style={datePreset !== 'all' ? ACTIVE_FIELD : undefined}>
                        <CalendarDays size={14} />
                        <select value={datePreset} onChange={e => setDatePreset(e.target.value as CustomerDatePreset)}
                            aria-label={t('customerProfiles.filter_date')} style={datePreset !== 'all' ? ACTIVE_TEXT : undefined}>
                            {DATE_PRESETS.map(p => (
                                <option key={p.key} value={p.key}>
                                    {p.key === 'all' ? `${t('customerProfiles.filter_date')}: ${t(p.labelKey)}` : t(p.labelKey)}
                                </option>
                            ))}
                        </select>
                    </label>
                    {datePreset === 'custom' && (
                        <div className="sr-custom-range">
                            <label className="sr-field">
                                <span className="sr-field-label">{t('customerProfiles.date_from')}</span>
                                <input type="date" value={customFrom} max={customTo || undefined} onChange={e => setCustomFrom(e.target.value)} />
                            </label>
                            <span className="sr-range-dash" aria-hidden="true">–</span>
                            <label className="sr-field">
                                <span className="sr-field-label">{t('customerProfiles.date_to')}</span>
                                <input type="date" value={customTo} min={customFrom || undefined} onChange={e => setCustomTo(e.target.value)} />
                            </label>
                        </div>
                    )}
                    <label className="sr-field" title={t('customerProfiles.sort_by')}>
                        <ArrowUpDown size={14} />
                        <select value={sortKey} onChange={e => { const key = e.target.value as SortKey; setSortKey(key); setSortDir(defaultSortDir(key)); }}
                            aria-label={t('customerProfiles.sort_by')}>
                            {SORT_OPTIONS.map(o => <option key={o.key} value={o.key}>{t(o.labelKey)}</option>)}
                        </select>
                    </label>
                    <button type="button" className="sr-field" onClick={() => setSortDir(d => d === 'asc' ? 'desc' : 'asc')}
                        title={t(sortDir === 'asc' ? 'customerProfiles.sort_asc' : 'customerProfiles.sort_desc')}
                        aria-label={t(sortDir === 'asc' ? 'customerProfiles.sort_asc' : 'customerProfiles.sort_desc')}
                        style={{ fontFamily: 'inherit', color: 'var(--text-secondary)' }}>
                        {sortDir === 'asc' ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
                    </button>
                    {filtersActive && (
                        <button type="button" className="sr-reset" onClick={resetFilters}>
                            <X size={14} /> {t('customerProfiles.reset_filters')}
                        </button>
                    )}
                </div>
            </div>

            {/* Table */}
            {loading ? (
                <div style={{ textAlign: 'center', padding: '4rem', color: 'var(--text-tertiary)' }}>{t('customerProfiles.loading')}</div>
            ) : filtered.length === 0 ? (
                <div className="glass-panel" style={{ textAlign: 'center', padding: '4rem 2rem' }}>
                    <Users size={48} color="var(--surface-border)" style={{ margin: '0 auto 1rem', display: 'block' }} />
                    <h3 style={{ color: 'var(--text-secondary)' }}>{customers.length === 0 ? t('customerProfiles.empty') : t('customerProfiles.empty_filtered')}</h3>
                    <p style={{ color: 'var(--text-tertiary)' }}>
                        {customers.length === 0 ? t('customerProfiles.empty_desc') : t('customerProfiles.empty_filtered_desc')}
                    </p>
                    {customers.length > 0 && filtersActive && (
                        <button type="button" className="btn btn-secondary" onClick={resetFilters} style={{ marginTop: '0.75rem' }}>
                            {t('customerProfiles.reset_filters')}
                        </button>
                    )}
                </div>
            ) : (
                <div className="glass-panel" style={{ overflow: 'hidden' }}>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                            <thead>
                                <tr style={{ borderBottom: '2px solid var(--surface-border)', background: 'var(--surface-raised)', textAlign: 'left' }}>
                                    <th style={thStyle('name')}       onClick={() => handleSort('name')}>Customer Name{sortInd('name')}</th>
                                    <th style={{ ...thStyle('name'), cursor: 'default', color: 'var(--text-secondary)' }}>Type</th>
                                    <th style={{ ...thStyle('name'), cursor: 'default', color: 'var(--text-secondary)' }}>Phone</th>
                                    <th style={{ ...thStyle('name'), cursor: 'default', color: 'var(--text-secondary)' }}>Village</th>
                                    <th style={{ ...thStyle('name'), cursor: 'default', color: 'var(--text-secondary)' }}>Taluka</th>
                                    <th style={thStyle('district')}   onClick={() => handleSort('district')}>District{sortInd('district')}</th>
                                    <th style={thStyle('outstanding', 'right')} onClick={() => handleSort('outstanding')}>Outstanding{sortInd('outstanding')}</th>
                                    <th style={thStyle('lastOrder', 'right')}   onClick={() => handleSort('lastOrder')}>Last Purchase{sortInd('lastOrder')}</th>
                                    <th style={thStyle('totalSales', 'right')}  onClick={() => handleSort('totalSales')}>Total Sales{sortInd('totalSales')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {filtered.map(c => {
                                    const ct = customerType(c.channel);
                                    const fin = liveFinancials.get(c.id);
                                    return (
                                    <tr key={c.id}
                                        onClick={() => navigate(`/customers/${c.id}`)}
                                        style={{ borderBottom: '1px solid var(--surface-border)', cursor: 'pointer', transition: 'background 0.12s' }}
                                        onMouseEnter={e => { e.currentTarget.style.background = 'var(--surface-raised)'; }}
                                        onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                                    >
                                        <td style={{ padding: '0.75rem', fontWeight: 600, color: 'var(--text-primary)' }}>{c.name || '—'}</td>
                                        <td style={{ padding: '0.75rem' }}>
                                            <span style={{ padding: '0.15rem 0.55rem', borderRadius: '99px', fontSize: '0.7rem', fontWeight: 700, background: ct.bg, color: ct.color, whiteSpace: 'nowrap' }}>{ct.label}</span>
                                        </td>
                                        <td style={{ padding: '0.75rem' }}>
                                            {c.number
                                                ? <a href={`tel:${c.number}`} onClick={e => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', color: 'var(--primary-light)', textDecoration: 'none', fontSize: '0.83rem' }}><Phone size={12} />{c.number}</a>
                                                : <span style={{ color: 'var(--text-tertiary)' }}>—</span>}
                                        </td>
                                        <td style={{ padding: '0.75rem', color: 'var(--text-secondary)' }}>{c.atPost || '—'}</td>
                                        <td style={{ padding: '0.75rem', color: 'var(--text-secondary)' }}>{c.taluka || '—'}</td>
                                        <td style={{ padding: '0.75rem', color: 'var(--text-secondary)' }}>{c.district || '—'}</td>
                                        <td style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 700, color: (fin?.outstanding ?? 0) > 0 ? '#ef4444' : 'var(--text-tertiary)' }}>
                                            {(fin?.outstanding ?? 0) > 0 ? fmtINR(fin!.outstanding) : '—'}
                                        </td>
                                        <td style={{ padding: '0.75rem', textAlign: 'right', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>{formatDayKey(fin?.lastOrder ?? '')}</td>
                                        <td style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 600, color: 'var(--text-primary)' }}>{fmtINR(fin?.totalSales ?? 0)}</td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
}
