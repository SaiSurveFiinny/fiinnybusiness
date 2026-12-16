/**
 * Reports → "Stock Statement": the stock on hand, tax-wise (by GST %) or
 * supplier-wise, with a summary, the items behind each group and exports.
 *
 * Everything is calculated in utils/stockStatement.ts; this file only loads the
 * products and stock batches, holds the filters and draws the tables. It never
 * writes. The look reuses the GST Report cards, tiles and tables (.gstreg-*)
 * and the shared .sr-* toolbar controls.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    AlertCircle, BarChart3, Boxes, ChevronDown, ChevronRight, Download, FileSpreadsheet, FileText, FileType,
    Layers, Loader2, Package2, Printer, RotateCcw, Search, TrendingUp, X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useAnalyticsCollection } from '../hooks/useAnalyticsCollection';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { formatIsoDate, normalizeGstin } from '../utils/billFilters';
import { erpDateKey } from '../utils/dateRanges';
import { fmtINR } from '../utils/gstCalculator';
import { buildRegisterPrintHtml, downloadRegister, type RegisterExportFormat } from '../utils/gstRegisterExport';
import { openInvoicePrintWindow } from '../utils/printB2BInvoice';
import {
    buildStockStatement, filterStockLines, formatExpiry, groupStockBySupplier, groupStockByTax, stockStatementTables, stockTotals,
    type StatementBatch, type StatementProduct, type StockGroup, type StockView,
} from '../utils/stockStatement';

const VIEW_OPTIONS: { key: StockView; labelKey: string }[] = [
    { key: 'tax', labelKey: 'view_tax' },
    { key: 'supplier', labelKey: 'view_supplier' },
];

const EXPORT_OPTIONS: { format: RegisterExportFormat; labelKey: string; Icon: typeof FileText }[] = [
    { format: 'pdf', labelKey: 'export_pdf', Icon: FileText },
    { format: 'excel', labelKey: 'export_excel', Icon: FileSpreadsheet },
    { format: 'csv', labelKey: 'export_csv', Icon: FileType },
];

// English on purpose: these go into the exported files for the accountant.
const EXPORT_VIEW_LABEL: Record<StockView, string> = { tax: 'Tax-wise', supplier: 'Supplier-wise' };

/** Item rows drawn per group before "Show all" is pressed. */
const ROW_CAP = 200;

const money = (n: number) => `₹${fmtINR(n)}`;
const qtyText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

export default function StockStatementTab() {
    const { t } = useTranslation();
    const T = (key: string, options?: Record<string, unknown>) => t(`stock_statement.${key}`, options) as string;
    const { tenantId } = useAuth();
    const { showToast } = useToast();

    const [view, setView] = useState<StockView>('tax');
    const [includeZero, setIncludeZero] = useState(false);
    const [search, setSearch] = useState('');
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [uncapped, setUncapped] = useState<Set<string>>(new Set());
    const [menuOpen, setMenuOpen] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [missingOpen, setMissingOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    // ── Data ────────────────────────────────────────────────────────────────
    const productsState = useAnalyticsCollection(tenantId, 'products');
    const batchesState = useAnalyticsCollection(tenantId, 'inventoryBatches');
    const [business, setBusiness] = useState<{ tenantId: string; gstin: string; name: string }>();
    useEffect(() => {
        if (!tenantId) return;
        let alive = true;
        fetchInvoiceBranding(tenantId)
            .then(b => { if (alive) setBusiness({ tenantId, gstin: normalizeGstin(b.gstin), name: b.businessName || '' }); })
            .catch(() => { if (alive) setBusiness({ tenantId, gstin: '', name: '' }); });
        return () => { alive = false; };
    }, [tenantId]);
    const seller = business && business.tenantId === tenantId ? business : undefined;

    const loading = productsState.loading || batchesState.loading;
    const failed = Boolean(productsState.error || batchesState.error);

    const statement = useMemo(() => buildStockStatement(
        productsState.docs.map(d => ({ id: d.id, data: d.data() as StatementProduct })),
        batchesState.docs.map(d => ({ id: d.id, data: d.data() as StatementBatch })),
    ), [productsState.docs, batchesState.docs]);

    const lines = useMemo(() => filterStockLines(statement.lines, { search, includeZero }), [statement.lines, search, includeZero]);
    const totals = useMemo(() => stockTotals(lines), [lines]);
    const groups = useMemo(() => (view === 'tax' ? groupStockByTax(lines) : groupStockBySupplier(lines)), [view, lines]);
    const asOn = erpDateKey();

    // ── Export menu ─────────────────────────────────────────────────────────
    useEffect(() => {
        if (!menuOpen) return;
        const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [menuOpen]);

    const exportParts = () => ({
        tables: stockStatementTables(view, groups, totals),
        meta: {
            title: `Stock Statement (${EXPORT_VIEW_LABEL[view]})`,
            businessName: seller?.name ?? '',
            gstin: seller?.gstin ?? '',
            periodLabel: `As on ${formatIsoDate(asOn)}`,
            typeLabel: [includeZero ? 'All items' : 'Items in stock', search.trim() ? `Search: ${search.trim()}` : ''].filter(Boolean).join('  ·  '),
            fileBase: `stock-statement-${view === 'tax' ? 'tax-wise' : 'supplier-wise'}-${asOn}`,
        },
    });

    const runExport = async (format: RegisterExportFormat) => {
        setMenuOpen(false);
        setExporting(true);
        try {
            const { tables, meta } = exportParts();
            await downloadRegister(format, tables, meta);
        } catch (error) {
            console.error('Stock statement export failed', error);
            showToast(T('export_failed'), 'error');
        } finally {
            setExporting(false);
        }
    };

    const print = () => {
        setMenuOpen(false);
        const { tables, meta } = exportParts();
        openInvoicePrintWindow(buildRegisterPrintHtml(tables, meta));
    };

    // ── Pieces ──────────────────────────────────────────────────────────────
    const filtersActive = view !== 'tax' || includeZero || !!search;
    const resetFilters = () => { setView('tax'); setIncludeZero(false); setSearch(''); };
    const changeView = (next: StockView) => { setView(next); setOpen(new Set()); setUncapped(new Set()); };
    const toggle = (key: string) => setOpen(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
    });
    const allOpen = groups.length > 0 && groups.every(g => open.has(g.key));
    const toggleAll = () => setOpen(allOpen ? new Set() : new Set(groups.map(g => g.key)));

    const groupLabel = (g: StockGroup): string => (view === 'tax'
        ? (g.rate === null || g.rate === undefined ? T('no_rate') : `${T('gst')} ${g.rate}%`)
        : (g.supplier || T('no_supplier')));
    const rateText = (rate: number | null) => (rate === null ? '—' : `${rate}%`);
    const nothing = lines.length === 0;

    const groupDetail = (g: StockGroup) => {
        const showAll = uncapped.has(g.key);
        const count = view === 'tax' ? g.productRows.length : g.lines.length;
        return (
            <div className="gstreg-group-body">
                <div className="gstreg-scroll">
                    {view === 'tax' ? (
                        <table className="gstreg-table">
                            <thead><tr>
                                <th>{T('col_product')}</th>
                                <th>{T('col_category')}</th>
                                <th>{T('col_unit')}</th>
                                <th className="gstreg-num">{T('batches')}</th>
                                <th className="gstreg-num">{T('quantity')}</th>
                                <th className="gstreg-num">{T('col_rate')}</th>
                                <th className="gstreg-num">{T('stock_value')}</th>
                                <th className="gstreg-num">{T('gst')}</th>
                                <th className="gstreg-num">{T('value_with_gst')}</th>
                            </tr></thead>
                            <tbody>
                                {(showAll ? g.productRows : g.productRows.slice(0, ROW_CAP)).map(r => (
                                    <tr key={r.productId}>
                                        <td className="gstreg-party">{r.productName}</td>
                                        <td>{r.category || '—'}</td>
                                        <td>{r.unit || '—'}</td>
                                        <td className="gstreg-num">{r.batches}</td>
                                        <td className="gstreg-num gstreg-strong">{qtyText(r.qty)}</td>
                                        <td className="gstreg-num">{money(r.rate)}</td>
                                        <td className="gstreg-num gstreg-strong">{money(r.value)}</td>
                                        <td className="gstreg-num gstreg-cgst">{money(r.gst)}</td>
                                        <td className="gstreg-num">{money(r.valueWithGst)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <table className="gstreg-table">
                            <thead><tr>
                                <th>{T('col_product')}</th>
                                <th>{T('col_batch')}</th>
                                <th>{T('col_expiry')}</th>
                                <th>{T('col_unit')}</th>
                                <th className="gstreg-num">{T('quantity')}</th>
                                <th className="gstreg-num">{T('col_rate')}</th>
                                <th className="gstreg-num">{T('col_gst_pct')}</th>
                                <th className="gstreg-num">{T('stock_value')}</th>
                                <th className="gstreg-num">{T('gst')}</th>
                                <th className="gstreg-num">{T('value_with_gst')}</th>
                            </tr></thead>
                            <tbody>
                                {(showAll ? g.lines : g.lines.slice(0, ROW_CAP)).map(l => (
                                    <tr key={l.key}>
                                        <td className="gstreg-party">{l.productName}</td>
                                        <td className="gstreg-gstin">{l.batchNumber || '—'}</td>
                                        <td className="gstreg-date">{formatExpiry(l.expiryDate) || '—'}</td>
                                        <td>{l.unit || '—'}</td>
                                        <td className="gstreg-num gstreg-strong">{qtyText(l.qty)}</td>
                                        <td className="gstreg-num">{money(l.rate)}</td>
                                        <td className="gstreg-num">{rateText(l.gstRate)}</td>
                                        <td className="gstreg-num gstreg-strong">{money(l.value)}</td>
                                        <td className="gstreg-num gstreg-cgst">{money(l.gst)}</td>
                                        <td className="gstreg-num">{money(l.valueWithGst)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
                {!showAll && count > ROW_CAP && (
                    <div className="gstreg-more">
                        <button type="button" className="gstreg-link" onClick={() => setUncapped(prev => new Set(prev).add(g.key))}>
                            {T('show_all_rows', { n: count })}
                        </button>
                    </div>
                )}
            </div>
        );
    };

    // ── Render ──────────────────────────────────────────────────────────────
    return (
        <div className="gstreg animate-fade-in">
            <div className="gstreg-page-head">
                <h1 className="primary-gradient-text gstreg-title"><Boxes size={32} /> {T('title')}</h1>
                <p className="gstreg-subtitle">{T('subtitle', { date: formatIsoDate(asOn) })}</p>
            </div>

            {/* Search, export and filters */}
            <div className="gstreg-card sr-toolbar">
                <div className="gstreg-toolbar-row">
                    <div className="gstreg-search">
                        <Search size={18} className="gstreg-search-icon" />
                        <input type="text" className="input-field" value={search} onChange={e => setSearch(e.target.value)}
                            placeholder={T('search_ph')} aria-label={T('search_ph')} />
                        {search && (
                            <button type="button" className="sr-search-clear" onClick={() => setSearch('')}
                                title={T('clear_search')} aria-label={T('clear_search')}>
                                <X size={15} />
                            </button>
                        )}
                    </div>
                    {!loading && !failed && <span className="gstreg-count">{T('items_count', { n: totals.products })}</span>}

                    <div className="sr-export-group">
                        <div ref={menuRef} className="sr-export-anchor">
                            <button type="button" className="sr-export-btn sr-export-btn--solid"
                                onClick={() => setMenuOpen(v => !v)} disabled={loading || failed || exporting || nothing}
                                aria-haspopup="menu" aria-expanded={menuOpen}>
                                {exporting
                                    ? <><Loader2 size={16} className="gstreg-spin" /> {T('exporting')}</>
                                    : <><Download size={16} /> {T('export')} <span className="sr-export-sep" aria-hidden="true" /> <ChevronDown size={15} className="sr-export-chevron" /></>}
                            </button>
                            {menuOpen && !nothing && (
                                <div role="menu" className="sr-export-menu">
                                    <div className="sr-export-menu-head">{T(VIEW_OPTIONS.find(o => o.key === view)!.labelKey)} · {formatIsoDate(asOn)}</div>
                                    {EXPORT_OPTIONS.map(({ format, labelKey, Icon }) => (
                                        <button key={format} type="button" role="menuitem" className="sr-export-option" onClick={() => runExport(format)}>
                                            <span className="sr-export-option-icon" data-format={format}><Icon size={16} /></span>
                                            <span className="sr-export-option-label">{T(labelKey)}</span>
                                        </button>
                                    ))}
                                    <button type="button" role="menuitem" className="sr-export-option" onClick={print}>
                                        <span className="sr-export-option-icon" data-format="csv"><Printer size={16} /></span>
                                        <span className="sr-export-option-label">{T('print')}</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                <div className="sr-filters">
                    <span className="gstreg-filter-label">{T('view')}</span>
                    <div className="sr-seg" role="group" aria-label={T('view')}>
                        {VIEW_OPTIONS.map(o => (
                            <button key={o.key} type="button" className="sr-seg-btn" aria-pressed={view === o.key} onClick={() => changeView(o.key)}>
                                {T(o.labelKey)}
                            </button>
                        ))}
                    </div>

                    <span className="gstreg-filter-label">{T('show')}</span>
                    <div className="sr-seg" role="group" aria-label={T('show')}>
                        <button type="button" className="sr-seg-btn" aria-pressed={!includeZero} onClick={() => setIncludeZero(false)}>{T('show_in_stock')}</button>
                        <button type="button" className="sr-seg-btn" aria-pressed={includeZero} onClick={() => setIncludeZero(true)}>{T('show_all')}</button>
                    </div>

                    <span className="gstreg-period">{T('as_on', { date: formatIsoDate(asOn) })}</span>
                    {filtersActive && (
                        <button type="button" className="sr-reset" onClick={resetFilters}>
                            <RotateCcw size={13} /> {T('reset')}
                        </button>
                    )}
                </div>
            </div>

            {failed ? (
                <div className="gstreg-alert" role="alert">{T('load_failed')}</div>
            ) : loading ? (
                <div className="gstreg-loading">
                    <Loader2 className="gstreg-spin" size={36} />
                    <p>{T('loading')}</p>
                </div>
            ) : (
                <>
                    {statement.rateMissing.length > 0 && (
                        <div className="gstreg-alert" role="status">
                            <div className="gstreg-alert-head">
                                <span><strong>{T('rate_missing_title', { n: statement.rateMissing.length })}</strong> {T('rate_missing_desc')}</span>
                                <button type="button" className="gstreg-link" onClick={() => setMissingOpen(v => !v)} aria-expanded={missingOpen}>
                                    {T(missingOpen ? 'hide_list' : 'show_list')}
                                </button>
                            </div>
                            {missingOpen && (
                                <div className="gstreg-scroll">
                                    <table className="gstreg-table">
                                        <thead><tr>
                                            <th>{T('col_product')}</th>
                                            <th>{T('col_batch')}</th>
                                            <th>{T('col_supplier')}</th>
                                            <th className="gstreg-num">{T('quantity')}</th>
                                        </tr></thead>
                                        <tbody>
                                            {statement.rateMissing.map(l => (
                                                <tr key={l.key}>
                                                    <td className="gstreg-party">{l.productName}</td>
                                                    <td className="gstreg-gstin">{l.batchNumber || '—'}</td>
                                                    <td>{l.supplier || '—'}</td>
                                                    <td className="gstreg-num">{qtyText(l.qty)} {l.unit}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Stat tiles */}
                    <div className="gstreg-stats">
                        <div className="gstreg-stat">
                            <div className="gstreg-stat-label"><Package2 size={18} />{T('products')}</div>
                            <div className="gstreg-stat-value">{totals.products}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="blue">
                            <div className="gstreg-stat-label"><Layers size={18} />{T('quantity')}</div>
                            <div className="gstreg-stat-value">{qtyText(totals.qty)}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="green">
                            <div className="gstreg-stat-label"><BarChart3 size={18} />{T('stock_value')}</div>
                            <div className="gstreg-stat-value">{money(totals.value)}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="amber">
                            <div className="gstreg-stat-label"><TrendingUp size={18} />{T('gst_on_stock')}</div>
                            <div className="gstreg-stat-value">{money(totals.gst)}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="red">
                            <div className="gstreg-stat-label"><FileText size={18} />{T('value_with_gst')}</div>
                            <div className="gstreg-stat-value">{money(totals.valueWithGst)}</div>
                        </div>
                    </div>

                    {/* Summary: one row per GST rate / supplier */}
                    <div className="gstreg-card">
                        <h3 className="gstreg-heading">
                            <BarChart3 size={18} className="gstreg-heading-icon" /> {T(view === 'tax' ? 'summary_tax' : 'summary_supplier')}
                        </h3>
                        {nothing ? (
                            <div className="gstreg-empty"><AlertCircle size={32} /><p>{T('no_stock')}</p></div>
                        ) : (
                            <div className="gstreg-scroll">
                                <table className="gstreg-table">
                                    <thead><tr>
                                        <th>{T(view === 'tax' ? 'col_gst_rate' : 'col_supplier')}</th>
                                        <th className="gstreg-num">{T('products')}</th>
                                        <th className="gstreg-num">{T('batches')}</th>
                                        <th className="gstreg-num">{T('quantity')}</th>
                                        <th className="gstreg-num">{T('stock_value')}</th>
                                        <th className="gstreg-num">{T('gst')}</th>
                                        <th className="gstreg-num">{T('value_with_gst')}</th>
                                    </tr></thead>
                                    <tbody>
                                        {groups.map(g => (
                                            <tr key={g.key}>
                                                <td className="gstreg-party">{groupLabel(g)}</td>
                                                <td className="gstreg-num">{g.products}</td>
                                                <td className="gstreg-num">{g.batches}</td>
                                                <td className="gstreg-num">{qtyText(g.qty)}</td>
                                                <td className="gstreg-num gstreg-strong">{money(g.value)}</td>
                                                <td className="gstreg-num gstreg-cgst">{money(g.gst)}</td>
                                                <td className="gstreg-num">{money(g.valueWithGst)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                    <tfoot><tr>
                                        <td>{T('total')}</td>
                                        <td className="gstreg-num">{totals.products}</td>
                                        <td className="gstreg-num">{totals.batches}</td>
                                        <td className="gstreg-num">{qtyText(totals.qty)}</td>
                                        <td className="gstreg-num">{money(totals.value)}</td>
                                        <td className="gstreg-num gstreg-cgst">{money(totals.gst)}</td>
                                        <td className="gstreg-num">{money(totals.valueWithGst)}</td>
                                    </tr></tfoot>
                                </table>
                            </div>
                        )}
                    </div>

                    {/* The items behind each row */}
                    {!nothing && (
                        <div className="gstreg-card">
                            <h3 className="gstreg-heading">
                                <Package2 size={18} className="gstreg-heading-icon" data-tone="green" /> {T(view === 'tax' ? 'details_tax' : 'details_supplier')}
                                <button type="button" className="gstreg-link gstreg-heading-note" onClick={toggleAll}>
                                    {T(allOpen ? 'collapse_all' : 'expand_all')}
                                </button>
                            </h3>
                            <div className="gstreg-groups">
                                {groups.map(g => {
                                    const isOpen = open.has(g.key);
                                    return (
                                        <div key={g.key} className="gstreg-group">
                                            <button type="button" className="gstreg-group-head" onClick={() => toggle(g.key)} aria-expanded={isOpen}>
                                                {isOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                                                <span className="gstreg-group-name">{groupLabel(g)}</span>
                                                <span className="gstreg-group-meta">{T('group_meta', { products: g.products, qty: qtyText(g.qty) })}</span>
                                                <span className="gstreg-group-value">{money(g.value)}</span>
                                            </button>
                                            {isOpen && groupDetail(g)}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    <p className="gstreg-note">{T('note')}</p>
                </>
            )}
        </div>
    );
}
