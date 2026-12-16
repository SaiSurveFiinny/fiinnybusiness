/**
 * GST Report → "B2B" and "B2C Small" tabs.
 *
 * Shows the two GSTR-1 registers for the chosen period, for GST bills, Non-GST
 * bills or both. Everything is calculated in utils/gstr1.ts; this file only
 * loads the documents, holds the filters and draws the tables. It never writes.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { documentId, getDocs, query, where, type DocumentData, type QueryDocumentSnapshot } from 'firebase/firestore';
import {
    AlertCircle, BarChart3, CheckCircle2, ChevronDown, ChevronRight, Download, FileSpreadsheet, FileText, FileType,
    Loader2, Printer, RotateCcw, Search, TrendingUp, X,
} from 'lucide-react';
import { db } from '../firebase';
import { useToast } from '../contexts/ToastContext';
import { useAnalyticsCollection } from '../hooks/useAnalyticsCollection';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { formatIsoDate, normalizeGstin, safeFileName } from '../utils/billFilters';
import { fmtINR } from '../utils/gstCalculator';
import { zipBillsById, type ZipRegisterBuilder } from '../utils/gstInvoiceZip';
import {
    b2bTables, b2csTables, buildRegisterPrintHtml, buildRegisterWorkbook, downloadRegister, type RegisterExportFormat,
} from '../utils/gstRegisterExport';
import {
    buildB2BRegister, buildB2csRegister, buildRegisterDocs, productGstRate, resolveRegisterPeriod, reviewDocs,
    zeroRateProductIds,
    type RateRow, type RegisterDoc, type RegisterOrder, type RegisterPeriodMode, type RegisterReturn, type RegisterTotals,
} from '../utils/gstr1';
import { openInvoicePrintWindow } from '../utils/printB2BInvoice';
import type { TaxModeFilter } from '../utils/taxMode';
import { getTenantCollection } from '../utils/tenantPath';
import GstInvoiceZipButton from './GstInvoiceZipButton';

export type GstRegisterKind = 'b2b' | 'b2cs';

interface Props {
    kind: GstRegisterKind;
    tenantId: string | null | undefined;
    /** Every salesOrders document — the listener GSTReportsPage already holds. */
    salesDocs: QueryDocumentSnapshot<DocumentData>[];
    /** The month picked at the top of the page. */
    year: number;
    monthIndex: number;
}

const TYPE_OPTIONS: { key: TaxModeFilter; labelKey: string }[] = [
    { key: 'gst', labelKey: 'type_gst' },
    { key: 'non_gst', labelKey: 'type_non_gst' },
    { key: 'all', labelKey: 'type_all' },
];

const PERIOD_OPTIONS: { key: RegisterPeriodMode; labelKey: string }[] = [
    { key: 'month', labelKey: 'period_month' },
    { key: 'fy', labelKey: 'period_fy' },
    { key: 'range', labelKey: 'period_range' },
];

const EXPORT_OPTIONS: { format: RegisterExportFormat; labelKey: string; Icon: typeof FileText }[] = [
    { format: 'pdf', labelKey: 'export_pdf', Icon: FileText },
    { format: 'excel', labelKey: 'export_excel', Icon: FileSpreadsheet },
    { format: 'csv', labelKey: 'export_csv', Icon: FileType },
];

// English on purpose: these go into the exported files for the accountant.
const EXPORT_TYPE_LABEL: Record<TaxModeFilter, string> = { gst: 'GST', non_gst: 'Non-GST', all: 'GST + Non-GST' };
const EXPORT_TYPE_SLUG: Record<TaxModeFilter, string> = { gst: 'gst', non_gst: 'non-gst', all: 'all' };

/** Documents drawn before "Show all" is pressed — a busy counter can bill hundreds a month. */
const ROW_CAP = 200;
/** Firestore allows at most 30 values in an `in` filter. */
const IN_LIMIT = 30;
const ID_SEPARATOR = '\u0001';

/** The GST % of just the given products (null = none set / not found). */
async function fetchProductRates(tenantId: string, ids: string[]): Promise<Map<string, number | null>> {
    const rates = new Map<string, number | null>(ids.map(id => [id, null]));
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += IN_LIMIT) chunks.push(ids.slice(i, i + IN_LIMIT));
    const snaps = await Promise.all(chunks.map(chunk =>
        getDocs(query(getTenantCollection(db, tenantId, 'products'), where(documentId(), 'in', chunk)))));
    for (const snap of snaps) for (const d of snap.docs) rates.set(d.id, productGstRate(d.data().gstPct));
    return rates;
}

const money = (n: number) => `₹${fmtINR(n)}`;
const rowTax = (r: RateRow) => r.cgst + r.sgst + r.igst;

export default function GstRegisterTab({ kind, tenantId, salesDocs, year, monthIndex }: Props) {
    const { t } = useTranslation();
    const T = (key: string, options?: Record<string, unknown>) => t(`gst_reports.reg.${key}`, options) as string;
    const { showToast } = useToast();
    const isB2B = kind === 'b2b';

    const [taxFilter, setTaxFilter] = useState<TaxModeFilter>('gst');
    const [periodMode, setPeriodMode] = useState<RegisterPeriodMode>('month');
    const [customFrom, setCustomFrom] = useState('');
    const [customTo, setCustomTo] = useState('');
    const [search, setSearch] = useState('');
    const [menuOpen, setMenuOpen] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [reviewOpen, setReviewOpen] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    // ── Data ────────────────────────────────────────────────────────────────
    const returnsState = useAnalyticsCollection(tenantId, 'returns');
    const [business, setBusiness] = useState<{ tenantId: string; gstin: string; name: string }>();
    useEffect(() => {
        if (!tenantId) return;
        let alive = true;
        fetchInvoiceBranding(tenantId).then(b => {
            if (alive) setBusiness({ tenantId, gstin: normalizeGstin(b.gstin), name: b.businessName || '' });
        });
        return () => { alive = false; };
    }, [tenantId]);
    const seller = business && business.tenantId === tenantId ? business : undefined;

    const orders = useMemo(() => salesDocs.map(d => ({ id: d.id, data: d.data() as RegisterOrder })), [salesDocs]);
    const returns = useMemo(() => returnsState.docs.map(d => ({ id: d.id, data: d.data() as RegisterReturn })), [returnsState.docs]);
    const period = useMemo(
        () => resolveRegisterPeriod(periodMode, year, monthIndex, customFrom, customTo),
        [periodMode, year, monthIndex, customFrom, customTo],
    );

    // A POS line saved at 0% is Non-GST only when its product is 0% too, so the
    // products on those lines (and only those) are read from the product master.
    const zeroKey = useMemo(() => zeroRateProductIds(orders, period.from, period.to).join(ID_SEPARATOR), [orders, period.from, period.to]);
    const [rates, setRates] = useState<{ key: string; map?: Map<string, number | null> }>();
    useEffect(() => {
        if (!tenantId || !zeroKey) return;
        let alive = true;
        fetchProductRates(tenantId, zeroKey.split(ID_SEPARATOR))
            .then(map => { if (alive) setRates({ key: zeroKey, map }); })
            .catch(() => { if (alive) setRates({ key: zeroKey }); });
        return () => { alive = false; };
    }, [tenantId, zeroKey]);
    const ratesReady = !zeroKey || rates?.key === zeroKey;
    const productRates = useMemo(
        () => (!zeroKey ? new Map<string, number | null>() : rates?.key === zeroKey ? rates.map : undefined),
        [zeroKey, rates],
    );
    const ratesFailed = !!zeroKey && ratesReady && !productRates;

    const loading = !seller || !ratesReady || returnsState.loading;
    const built = useMemo(() => (loading ? null : buildRegisterDocs({
        orders, returns, sellerGstin: seller?.gstin, from: period.from, to: period.to, productRates,
    })), [loading, orders, returns, seller?.gstin, period.from, period.to, productRates]);

    const docs = built?.docs;
    const b2b = useMemo(() => (docs && isB2B ? buildB2BRegister(docs, taxFilter, search) : null), [docs, isB2B, taxFilter, search]);
    const b2cs = useMemo(() => (docs && !isB2B ? buildB2csRegister(docs, taxFilter, search) : null), [docs, isB2B, taxFilter, search]);
    const review = useMemo(() => (docs ? reviewDocs(docs, isB2B) : []), [docs, isB2B]);

    const sales = b2b?.invoices ?? b2cs?.bills ?? [];
    const credits = b2b?.creditNotes ?? b2cs?.creditNotes ?? [];
    const salesTotals = b2b?.invoiceTotals ?? b2cs?.billTotals;
    const creditTotals = b2b?.creditTotals ?? b2cs?.creditTotals;
    const netTotals = b2b?.netTotals ?? b2cs?.netTotals;
    const nothingToExport = sales.length === 0 && credits.length === 0;

    // ── Export menu ─────────────────────────────────────────────────────────
    useEffect(() => {
        if (!menuOpen) return;
        const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [menuOpen]);

    const exportParts = () => {
        const tables = b2b ? b2bTables(b2b) : b2cs ? b2csTables(b2cs) : [];
        const meta = {
            title: isB2B ? 'B2B Register' : 'B2C Small Register',
            businessName: seller?.name ?? '',
            gstin: seller?.gstin ?? '',
            periodLabel: period.label,
            typeLabel: EXPORT_TYPE_LABEL[taxFilter],
            fileBase: `gst-${isB2B ? 'b2b' : 'b2c-small'}-${EXPORT_TYPE_SLUG[taxFilter]}-${period.slug}`,
        };
        return { tables, meta };
    };

    const runExport = async (format: RegisterExportFormat) => {
        setMenuOpen(false);
        setExporting(true);
        try {
            const { tables, meta } = exportParts();
            await downloadRegister(format, tables, meta);
        } catch (error) {
            console.error('GST register export failed', error);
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

    // "Export PDFs (ZIP)": the bills listed below as PDFs, with this register as Excel.
    const zipBills = () => zipBillsById(orders, sales.map(d => d.id));
    const zipRegisters: ZipRegisterBuilder = async () => {
        const { tables, meta } = exportParts();
        const { write } = await import('xlsx');
        const bytes = write(await buildRegisterWorkbook(tables, meta), { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
        return [{ name: `${meta.title} - ${safeFileName(period.label)}.xlsx`, data: new Uint8Array(bytes) }];
    };
    const zipFileBase = `${seller?.name || 'GST'} ${isB2B ? 'B2B Invoices' : 'B2C Bills'} ${EXPORT_TYPE_SLUG[taxFilter]} ${period.slug}`;

    // ── Pieces ──────────────────────────────────────────────────────────────
    const filtersActive = taxFilter !== 'gst' || periodMode !== 'month' || !!search;
    const resetFilters = () => { setTaxFilter('gst'); setPeriodMode('month'); setCustomFrom(''); setCustomTo(''); setSearch(''); };
    const periodText = periodMode === 'range' && period.slug === 'all' ? T('all_dates') : period.label;
    const partyName = (d: RegisterDoc) => d.party || T('walk_in');

    const badges = (d: RegisterDoc): ReactNode => (
        <>
            {taxFilter === 'all' && d.taxClass !== 'review' && (
                <span className="gstreg-badge" data-kind={d.taxClass}>{T(d.taxClass === 'gst' ? 'type_gst' : 'type_non_gst')}</span>
            )}
            {d.taxClass === 'review' && <span className="gstreg-badge" data-kind="review">{T('badge_review')}</span>}
            {d.taxClass !== 'review' && d.reviewLines.length > 0 && <span className="gstreg-badge" data-kind="warn">{T('badge_check')}</span>}
            {d.registered && d.gstinStatus !== 'valid' && <span className="gstreg-badge" data-kind="warn">{T('gstin_invalid')}</span>}
        </>
    );

    const rateCells = (r: RateRow): ReactNode => (
        <>
            <td className="gstreg-num">{r.rate}%</td>
            <td className="gstreg-num">{money(r.taxable)}</td>
            <td className="gstreg-num gstreg-cgst">{money(r.cgst)}</td>
            <td className="gstreg-num gstreg-sgst">{money(r.sgst)}</td>
            <td className="gstreg-num gstreg-igst">{money(r.igst)}</td>
            <td className="gstreg-num gstreg-tax">{money(rowTax(r))}</td>
        </>
    );

    const rateHead: ReactNode = (
        <>
            <th className="gstreg-num">{T('col_rate')}</th>
            <th className="gstreg-num">{T('col_taxable')}</th>
            <th className="gstreg-num">{T('cgst')}</th>
            <th className="gstreg-num">{T('sgst')}</th>
            <th className="gstreg-num">{T('igst')}</th>
            <th className="gstreg-num">{T('total_tax')}</th>
        </>
    );

    const totalCells = (tot: RegisterTotals): ReactNode => (
        <>
            <td className="gstreg-num">{money(tot.taxable)}</td>
            <td className="gstreg-num gstreg-cgst">{money(tot.cgst)}</td>
            <td className="gstreg-num gstreg-sgst">{money(tot.sgst)}</td>
            <td className="gstreg-num gstreg-igst">{money(tot.igst)}</td>
            <td className="gstreg-num gstreg-tax">{money(tot.totalTax)}</td>
        </>
    );

    /** One table row per GST rate; the document's own cells only on its first row. */
    const docRows = (list: RegisterDoc[], lead: (d: RegisterDoc) => ReactNode, leadColumns: number): ReactNode =>
        list.flatMap(d => d.rows.map((r, i) => (
            <tr key={`${d.kind}:${d.id}:${r.rate}`} data-continued={i < d.rows.length - 1 ? 'true' : undefined}>
                {i === 0 ? lead(d) : <td colSpan={leadColumns} />}
                {rateCells(r)}
            </tr>
        )));

    const showMore = (total: number): ReactNode => (!showAll && total > ROW_CAP ? (
        <div className="gstreg-more">
            <button type="button" className="gstreg-link" onClick={() => setShowAll(true)}>{T('show_all', { n: total })}</button>
        </div>
    ) : null);
    const capped = (list: RegisterDoc[]) => (showAll ? list : list.slice(0, ROW_CAP));

    const reviewReason = (d: RegisterDoc): ReactNode => (d.reviewReason === 'no_tax_details'
        ? T('reason_no_tax')
        : d.reviewLines.map((line, i) => (
            <div key={i}>
                <span className="gstreg-strong">{line.name}</span> · {money(line.amount)} · {line.issue === 'rate_not_set'
                    ? T('reason_rate_not_set')
                    : T('reason_rate_differs', { rate: line.productRate })}
            </div>
        )));

    // ── Render ──────────────────────────────────────────────────────────────
    return (
        <div className="gstreg">
            {/* Search, export and filters */}
            <div className="gstreg-card sr-toolbar">
                <div className="gstreg-toolbar-row">
                    <div className="gstreg-search">
                        <Search size={18} className="gstreg-search-icon" />
                        <input type="text" className="input-field" value={search} onChange={e => setSearch(e.target.value)}
                            placeholder={T(isB2B ? 'search_ph_b2b' : 'search_ph_b2cs')} aria-label={T(isB2B ? 'search_ph_b2b' : 'search_ph_b2cs')} />
                        {search && (
                            <button type="button" className="sr-search-clear" onClick={() => setSearch('')}
                                title={T('clear_search')} aria-label={T('clear_search')}>
                                <X size={15} />
                            </button>
                        )}
                    </div>
                    {salesTotals && <span className="gstreg-count">{salesTotals.count} {T(isB2B ? 'invoices' : 'bills').toLowerCase()}</span>}

                    <div className="sr-export-group">
                        <div ref={menuRef} className="sr-export-anchor">
                            <button type="button" className="sr-export-btn sr-export-btn--outline"
                                onClick={() => setMenuOpen(open => !open)} disabled={loading || exporting || nothingToExport}
                                aria-haspopup="menu" aria-expanded={menuOpen}>
                                {exporting
                                    ? <><Loader2 size={16} className="gstreg-spin" /> {T('exporting')}</>
                                    : <><Download size={16} /> {T('export')} <span className="sr-export-sep" aria-hidden="true" /> <ChevronDown size={15} className="sr-export-chevron" /></>}
                            </button>
                            {menuOpen && !nothingToExport && (
                                <div role="menu" className="sr-export-menu">
                                    <div className="sr-export-menu-head">{periodText} · {T(TYPE_OPTIONS.find(o => o.key === taxFilter)!.labelKey)}</div>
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
                        <GstInvoiceZipButton getBills={zipBills} count={sales.length} periodLabel={period.label} fileBase={zipFileBase}
                            registers={zipRegisters} auditModule={isB2B ? 'B2B Invoice' : 'POS Billing'} disabled={loading || exporting} />
                    </div>
                </div>

                <div className="sr-filters">
                    <span className="gstreg-filter-label">{T('type')}</span>
                    <div className="sr-seg" role="group" aria-label={T('type')}>
                        {TYPE_OPTIONS.map(o => (
                            <button key={o.key} type="button" className="sr-seg-btn" aria-pressed={taxFilter === o.key} onClick={() => setTaxFilter(o.key)}>
                                {T(o.labelKey)}
                            </button>
                        ))}
                    </div>

                    <span className="gstreg-filter-label">{T('period')}</span>
                    <div className="sr-seg" role="group" aria-label={T('period')}>
                        {PERIOD_OPTIONS.map(o => (
                            <button key={o.key} type="button" className="sr-seg-btn" aria-pressed={periodMode === o.key} onClick={() => setPeriodMode(o.key)}>
                                {T(o.labelKey)}
                            </button>
                        ))}
                    </div>

                    {periodMode === 'range' && (
                        <div className="sr-custom-range">
                            <label className="sr-field">
                                <span className="sr-field-label">{T('date_from')}</span>
                                <input type="date" value={customFrom} max={customTo || undefined} onChange={e => setCustomFrom(e.target.value)} />
                            </label>
                            <span className="sr-range-dash" aria-hidden="true">–</span>
                            <label className="sr-field">
                                <span className="sr-field-label">{T('date_to')}</span>
                                <input type="date" value={customTo} min={customFrom || undefined} onChange={e => setCustomTo(e.target.value)} />
                            </label>
                        </div>
                    )}

                    <span className="gstreg-period">{periodText}</span>
                    {filtersActive && (
                        <button type="button" className="sr-reset" onClick={resetFilters}>
                            <RotateCcw size={13} /> {T('reset')}
                        </button>
                    )}
                </div>
            </div>

            {loading || !salesTotals || !creditTotals || !netTotals ? (
                <div className="gstreg-loading">
                    <Loader2 className="gstreg-spin" size={36} />
                    <p>{T('loading')}</p>
                </div>
            ) : (
                <>
                    {/* Notices */}
                    {!seller?.gstin && <div className="gstreg-alert" role="status">{T('seller_gstin_missing')}</div>}
                    {returnsState.error && <div className="gstreg-alert" role="status">{T('returns_failed')}</div>}
                    {ratesFailed && <div className="gstreg-alert" role="status">{T('rates_failed')}</div>}
                    {review.length > 0 && (
                        <div className="gstreg-alert" role="status">
                            <div className="gstreg-alert-head">
                                <span><strong>{T('review_title', { n: review.length })}</strong> {T('review_desc')}</span>
                                <button type="button" className="gstreg-link" onClick={() => setReviewOpen(open => !open)} aria-expanded={reviewOpen}>
                                    {T(reviewOpen ? 'review_hide' : 'review_show')}
                                </button>
                            </div>
                            {reviewOpen && (
                                <>
                                    <div className="gstreg-scroll">
                                        <table className="gstreg-table">
                                            <thead><tr>
                                                <th>{T(isB2B ? 'col_invoice_no' : 'col_bill_no')}</th>
                                                <th>{T('col_date')}</th>
                                                <th>{T(isB2B ? 'col_buyer' : 'col_customer')}</th>
                                                <th className="gstreg-num">{T(isB2B ? 'invoice_value' : 'bill_value')}</th>
                                                <th>{T('col_issue')}</th>
                                            </tr></thead>
                                            <tbody>
                                                {review.map(d => (
                                                    <tr key={`${d.kind}:${d.id}`}>
                                                        <td className="gstreg-no">{d.number}</td>
                                                        <td className="gstreg-date">{formatIsoDate(d.date)}</td>
                                                        <td className="gstreg-party">{partyName(d)}</td>
                                                        <td className="gstreg-num">{money(d.value)}</td>
                                                        <td>{reviewReason(d)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                    <p className="gstreg-net">{T('review_fix')}</p>
                                </>
                            )}
                        </div>
                    )}

                    {/* Stat tiles — what goes into the return: bills less credit notes */}
                    <div className="gstreg-stats">
                        <div className="gstreg-stat">
                            <div className="gstreg-stat-label"><FileText size={18} />{T(isB2B ? 'invoices' : 'bills')}</div>
                            <div className="gstreg-stat-value">{netTotals.count}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="green">
                            <div className="gstreg-stat-label"><BarChart3 size={18} />{T('taxable_value')}</div>
                            <div className="gstreg-stat-value">{money(netTotals.taxable)}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="amber">
                            <div className="gstreg-stat-label"><TrendingUp size={18} />{T('cgst')}</div>
                            <div className="gstreg-stat-value">{money(netTotals.cgst)}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="amber">
                            <div className="gstreg-stat-label"><TrendingUp size={18} />{T('sgst')}</div>
                            <div className="gstreg-stat-value">{money(netTotals.sgst)}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="blue">
                            <div className="gstreg-stat-label"><TrendingUp size={18} />{T('igst')}</div>
                            <div className="gstreg-stat-value">{money(netTotals.igst)}</div>
                        </div>
                        <div className="gstreg-stat" data-tone="red">
                            <div className="gstreg-stat-label"><CheckCircle2 size={18} />{T('total_tax')}</div>
                            <div className="gstreg-stat-value">{money(netTotals.totalTax)}</div>
                        </div>
                    </div>
                    {creditTotals.count > 0 && (
                        <p className="gstreg-note">
                            {T('after_credit', { n: creditTotals.count, taxable: fmtINR(creditTotals.taxable), tax: fmtINR(creditTotals.totalTax) })}
                        </p>
                    )}

                    {/* B2C Small: the summary that is filed */}
                    {b2cs && (
                        <div className="gstreg-card">
                            <h3 className="gstreg-heading">
                                <BarChart3 size={18} className="gstreg-heading-icon" /> {T('b2cs_summary_title')}
                            </h3>
                            {b2cs.summary.length === 0 ? (
                                <div className="gstreg-empty"><AlertCircle size={32} /><p>{T('no_bills')}</p></div>
                            ) : (
                                <div className="gstreg-scroll">
                                    <table className="gstreg-table">
                                        <thead><tr>
                                            <th>{T('col_pos')}</th>
                                            <th className="gstreg-num">{T('col_rate')}</th>
                                            <th className="gstreg-num">{T('bills')}</th>
                                            <th className="gstreg-num">{T('col_sales_taxable')}</th>
                                            <th className="gstreg-num">{T('col_credit_taxable')}</th>
                                            <th className="gstreg-num">{T('col_net_taxable')}</th>
                                            <th className="gstreg-num">{T('cgst')}</th>
                                            <th className="gstreg-num">{T('sgst')}</th>
                                            <th className="gstreg-num">{T('igst')}</th>
                                            <th className="gstreg-num">{T('total_tax')}</th>
                                        </tr></thead>
                                        <tbody>
                                            {b2cs.summary.map(r => (
                                                <tr key={`${r.stateCode}:${r.rate}`}>
                                                    <td className="gstreg-party">{r.placeOfSupply || T('pos_not_set')}</td>
                                                    <td className="gstreg-num gstreg-strong">{r.rate}%</td>
                                                    <td className="gstreg-num">{r.billCount}</td>
                                                    <td className="gstreg-num">{money(r.grossTaxable)}</td>
                                                    <td className="gstreg-num">{money(r.creditTaxable)}</td>
                                                    <td className="gstreg-num gstreg-strong">{money(r.taxable)}</td>
                                                    <td className="gstreg-num gstreg-cgst">{money(r.cgst)}</td>
                                                    <td className="gstreg-num gstreg-sgst">{money(r.sgst)}</td>
                                                    <td className="gstreg-num gstreg-igst">{money(r.igst)}</td>
                                                    <td className="gstreg-num gstreg-tax">{money(r.totalTax)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                        <tfoot><tr>
                                            <td>{T('total')}</td>
                                            <td />
                                            <td className="gstreg-num">{b2cs.billTotals.count}</td>
                                            <td className="gstreg-num">{money(b2cs.billTotals.taxable)}</td>
                                            <td className="gstreg-num">{money(b2cs.creditTotals.taxable)}</td>
                                            {totalCells(b2cs.netTotals)}
                                        </tr></tfoot>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}

                    {/* The bills themselves */}
                    <div className="gstreg-card">
                        <h3 className="gstreg-heading">
                            <CheckCircle2 size={18} className="gstreg-heading-icon" data-tone="green" />
                            {T(isB2B ? 'b2b_invoices_title' : 'b2cs_bills_title')} ({sales.length})
                        </h3>
                        {sales.length === 0 ? (
                            <div className="gstreg-empty"><AlertCircle size={32} /><p>{T(isB2B ? 'no_invoices' : 'no_bills')}</p></div>
                        ) : (
                            <>
                                <div className="gstreg-scroll">
                                    <table className="gstreg-table">
                                        <thead><tr>
                                            <th>{T(isB2B ? 'col_invoice_no' : 'col_bill_no')}</th>
                                            <th>{T('col_date')}</th>
                                            <th>{T(isB2B ? 'col_buyer' : 'col_customer')}</th>
                                            {isB2B && <th>{T('col_gstin')}</th>}
                                            {isB2B && <th>{T('col_pos')}</th>}
                                            <th className="gstreg-num">{T(isB2B ? 'invoice_value' : 'bill_value')}</th>
                                            {rateHead}
                                        </tr></thead>
                                        <tbody>
                                            {docRows(capped(sales), d => (
                                                <>
                                                    <td className="gstreg-no">{d.number}</td>
                                                    <td className="gstreg-date">{formatIsoDate(d.date)}</td>
                                                    <td className="gstreg-party">{partyName(d)}{badges(d)}</td>
                                                    {isB2B && <td className="gstreg-gstin">{d.gstin}</td>}
                                                    {isB2B && <td>{d.placeOfSupply || T('pos_not_set')}</td>}
                                                    <td className="gstreg-num gstreg-strong">{money(d.value)}</td>
                                                </>
                                            ), isB2B ? 6 : 4)}
                                        </tbody>
                                        <tfoot><tr>
                                            <td colSpan={isB2B ? 5 : 3}>{T('total')}</td>
                                            <td className="gstreg-num">{money(salesTotals.value)}</td>
                                            <td />
                                            {totalCells(salesTotals)}
                                        </tr></tfoot>
                                    </table>
                                </div>
                                {showMore(sales.length)}
                            </>
                        )}
                    </div>

                    {/* Credit notes issued in the period */}
                    {credits.length > 0 && (
                        <div className="gstreg-card">
                            <h3 className="gstreg-heading">
                                <ChevronRight size={18} /> {T(isB2B ? 'b2b_credit_title' : 'b2cs_credit_title')} ({credits.length})
                            </h3>
                            <div className="gstreg-scroll">
                                <table className="gstreg-table">
                                    <thead><tr>
                                        <th>{T('col_note_no')}</th>
                                        <th>{T('col_date')}</th>
                                        <th>{T(isB2B ? 'col_against' : 'col_against_bill')}</th>
                                        <th>{T(isB2B ? 'col_buyer' : 'col_customer')}</th>
                                        {isB2B && <th>{T('col_gstin')}</th>}
                                        <th className="gstreg-num">{T('col_note_value')}</th>
                                        {rateHead}
                                    </tr></thead>
                                    <tbody>
                                        {docRows(capped(credits), d => (
                                            <>
                                                <td className="gstreg-no">{d.number}</td>
                                                <td className="gstreg-date">{formatIsoDate(d.date)}</td>
                                                <td>
                                                    {d.originalNumber || '—'}
                                                    {d.originalDate && <div className="gstreg-muted">{formatIsoDate(d.originalDate)}</div>}
                                                </td>
                                                <td className="gstreg-party">{partyName(d)}{badges(d)}</td>
                                                {isB2B && <td className="gstreg-gstin">{d.gstin}</td>}
                                                <td className="gstreg-num gstreg-strong">{money(d.value)}</td>
                                            </>
                                        ), isB2B ? 6 : 5)}
                                    </tbody>
                                    <tfoot><tr>
                                        <td colSpan={isB2B ? 5 : 4}>{T('total')}</td>
                                        <td className="gstreg-num">{money(creditTotals.value)}</td>
                                        <td />
                                        {totalCells(creditTotals)}
                                    </tr></tfoot>
                                </table>
                            </div>
                            {showMore(credits.length)}
                        </div>
                    )}

                    <p className="gstreg-note">
                        {T('pos_note')}
                        {built && built.notBills > 0 && <> {T('not_bills', { n: built.notBills })}</>}
                    </p>
                </>
            )}
        </div>
    );
}
