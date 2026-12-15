import { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, Loader2, Search, X, Printer, FileText, Download, ChevronDown, FileSpreadsheet, FileType, FileDown, CalendarDays } from 'lucide-react';
import { query, where, onSnapshot, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';
import { useTranslation } from 'react-i18next';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { PosInvoicePreview } from '../components/PosInvoicePreview';
import { isB2BGstInvoice, b2bInvoiceBalance } from '../utils/b2bSalesReturn';
import { openInvoicePrintWindow, printB2BInvoice } from '../utils/printB2BInvoice';
import { renderB2BCreditNoteHtml } from '../utils/b2bCreditNoteHtml';
import {
  downloadSalesReturnsTable, downloadReturnDocumentsPdf,
  type SalesReturnTableFormat, type SalesReturnExportRow, type ReturnDocument,
} from '../utils/salesReturnsExport';
import {
  isoDay, dayInRange, resolveSalesReturnDateRange, matchesSalesReturnSearch,
  type SalesReturnDateField, type SalesReturnDatePreset, type SalesReturnTypeFilter,
} from '../utils/salesReturnsFilter';

const TABLE_EXPORT_OPTIONS: { format: SalesReturnTableFormat; labelKey: string; Icon: typeof FileText }[] = [
  { format: 'pdf', labelKey: 'salesReturns.export_pdf', Icon: FileText },
  { format: 'excel', labelKey: 'salesReturns.export_excel', Icon: FileSpreadsheet },
  { format: 'csv', labelKey: 'salesReturns.export_csv', Icon: FileType },
];

const DATE_PRESETS: { key: SalesReturnDatePreset; labelKey: string }[] = [
  { key: 'all', labelKey: 'salesReturns.period_all' },
  { key: 'today', labelKey: 'salesReturns.period_today' },
  { key: 'yesterday', labelKey: 'salesReturns.period_yesterday' },
  { key: 'last7', labelKey: 'salesReturns.period_last7' },
  { key: 'last30', labelKey: 'salesReturns.period_last30' },
  { key: 'custom', labelKey: 'salesReturns.period_custom' },
];

const TYPE_FILTERS: { key: SalesReturnTypeFilter; labelKey: string }[] = [
  { key: 'all', labelKey: 'salesReturns.type_all' },
  { key: 'b2b', labelKey: 'salesReturns.type_b2b' },
  { key: 'pos', labelKey: 'salesReturns.type_pos' },
];

// A returned original sale: a POS (B2C) bill or a B2B GST invoice.
interface SalesOrder {
  id: string;
  orderNumber?: string;
  retailerName?: string;
  phoneNumber?: string;
  address?: string;
  pin?: string;
  taluka?: string;
  district?: string;
  invoiceType?: string;
  invoiceDate?: string;
  createdAt?: any;
  paymentMethod?: string;
  grandTotal?: number;
  returnTotal?: number;
  hasReturns?: boolean;
  deleted?: boolean;
  lineItems?: any[];
  // B2B GST invoice fields (absent on POS bills).
  retailerId?: string;
  buyerGstin?: string;
  buyerContact?: string;
  amountPaid?: number;
  paidAmount?: number;
  paymentStatus?: string;
}

interface ReturnLine {
  lineIdx?: number;
  productName: string;
  mfgCompany?: string;
  batchNo?: string;
  expDate?: string;
  unit?: string;
  mrp?: number;
  gstPct?: number;
  originalQty?: number;
  returnQty: number;
  amount: number;
  unitValue?: number; // B2B: GST-inclusive rate per returned unit
}

interface ReturnDoc {
  id: string;
  returnNumber?: string;
  originalOrderId: string;
  originalOrderNumber?: string;
  customerName?: string;
  phoneNumber?: string;
  address?: string;
  pin?: string;
  taluka?: string;
  district?: string;
  lineItems: ReturnLine[];
  returnTotal?: number;
  reason?: string;
  refundMethod?: string;
  notes?: string;
  status?: string;
  returnDate?: string;
  createdAt?: any;
  // B2B credit note fields (channel 'b2b'; absent on POS returns).
  channel?: string;
  buyerGstin?: string;
  buyerAddress?: string;
  originalInvoiceDate?: string;
  originalInvoiceTotal?: number;
  taxableReturn?: number;
  cgstReturn?: number;
  sgstReturn?: number;
  totalTaxReturn?: number;
  roundOff?: number;
  settlement?: string;
}

// B2C only — a sale that is neither a B2B GST invoice nor a plain B2B Sales
// Order (orderNumber 'SO-…'). Mirrors ReturnsPage/OrderHistoryPage.
function isB2C(o: { invoiceType?: string; orderNumber?: string }): boolean {
  return o.invoiceType !== 'B2B_GST' && !(o.orderNumber || '').startsWith('SO-');
}

const fmtINR = (n: number) => `₹${(Number.isFinite(n) ? n : 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const toDateStr = (o: { invoiceDate?: string; createdAt?: any }) =>
  o.invoiceDate || (o.createdAt?.toDate ? o.createdAt.toDate().toLocaleDateString() : '—');
const returnDateStr = (r: ReturnDoc) =>
  r.returnDate || (r.createdAt?.toDate ? r.createdAt.toDate().toLocaleDateString() : '—');

const phoneOf = (v: unknown) => String(v ?? '').trim();
// The mobile recorded on the original sale: a B2B invoice's buyerContact (filled
// from the selected retailer) or a POS bill's customer phoneNumber — the same
// number its return document prints. Falls back to the number copied onto the
// bill's returns. '' when none was recorded.
const recordedMobile = (o: SalesOrder, rets: ReturnDoc[]) =>
  phoneOf(isB2BGstInvoice(o) ? o.buyerContact : o.phoneNumber)
  || phoneOf(rets.find(r => phoneOf(r.phoneNumber))?.phoneNumber);

// `fullWidth` is set when this page is embedded as a POS Billing sub-tab, where it
// should fill the surface rather than sit inside its standalone centred column.
export default function SalesReturnsPage({ fullWidth = false }: { fullWidth?: boolean } = {}) {
  const { tenantId } = useAuth();
  const { showToast } = useToast();
  const { t } = useTranslation();
  const L = (key: string): string => t(`pos_bill.${key}`) as string;

  const [orders, setOrders] = useState<SalesOrder[]>([]);
  const [returns, setReturns] = useState<ReturnDoc[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [loadingReturns, setLoadingReturns] = useState(true);
  const [b2bReturns, setB2bReturns] = useState<ReturnDoc[]>([]);
  const [loadingB2bReturns, setLoadingB2bReturns] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  // Filters — applied in memory to the already-loaded records (no extra reads).
  const [dateField, setDateField] = useState<SalesReturnDateField>('return');
  const [datePreset, setDatePreset] = useState<SalesReturnDatePreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [typeFilter, setTypeFilter] = useState<SalesReturnTypeFilter>('all');
  const [branding, setBranding] = useState<any>(null);
  const [billFormat, setBillFormat] = useState<'A5' | 'A4'>('A5');

  const [selected, setSelected] = useState<SalesOrder | null>(null);
  // A specific return to print as a CREDIT NOTE (drives the print portal).
  const [printPayload, setPrintPayload] = useState<{ order: SalesOrder; ret: ReturnDoc } | null>(null);

  // Mobile numbers read from the linked retailer doc — only for bills that have
  // no number recorded on the bill or its returns (one read per such retailer).
  const [retailerMobiles, setRetailerMobiles] = useState<Record<string, string>>({});
  const requestedRetailers = useRef(new Set<string>());

  // Exports: table (PDF / Excel / CSV) and the combined return-documents PDF.
  const [tableMenuOpen, setTableMenuOpen] = useState(false);
  const [tableExporting, setTableExporting] = useState(false);
  const [docProgress, setDocProgress] = useState<{ done: number; total: number } | null>(null);
  const exportingRef = useRef(false); // blocks a second click before React re-renders
  const tableMenuRef = useRef<HTMLDivElement>(null);

  // Only bills that carry a completed Sales Return — driven by the additive
  // `hasReturns` linkage, NOT the whole order book. Order History still shows all.
  useEffect(() => {
    if (!tenantId) return;
    const unsub = onSnapshot(
      query(getTenantCollection(db, tenantId, 'salesOrders'), where('hasReturns', '==', true)),
      (snap) => {
        const list = snap.docs
          .map(d => ({ id: d.id, ...d.data() }) as SalesOrder)
          // POS (B2C) bills as before, plus B2B GST invoices with a B2B return.
          // Plain 'SO-' Sales Orders still have no return flow.
          .filter(o => (isB2C(o) || isB2BGstInvoice(o)) && !o.deleted);
        setOrders(list);
        setLoadingOrders(false);
      },
      () => setLoadingOrders(false),
    );
    return () => unsub();
  }, [tenantId]);

  // All B2C sales returns, grouped per original bill below.
  useEffect(() => {
    if (!tenantId) return;
    const unsub = onSnapshot(
      query(getTenantCollection(db, tenantId, 'returns'), where('channel', '==', 'b2c')),
      (snap) => {
        setReturns(snap.docs.map(d => ({ id: d.id, ...d.data() }) as ReturnDoc));
        setLoadingReturns(false);
      },
      () => setLoadingReturns(false),
    );
    return () => unsub();
  }, [tenantId]);

  // B2B sales returns (credit notes against B2B GST invoices) — a separate
  // listener so the POS one above stays exactly as it was.
  useEffect(() => {
    if (!tenantId) return;
    const unsub = onSnapshot(
      query(getTenantCollection(db, tenantId, 'returns'), where('channel', '==', 'b2b')),
      (snap) => {
        setB2bReturns(snap.docs.map(d => ({ id: d.id, ...d.data() }) as ReturnDoc));
        setLoadingB2bReturns(false);
      },
      () => setLoadingB2bReturns(false),
    );
    return () => unsub();
  }, [tenantId]);

  useEffect(() => {
    if (!tenantId) return;
    fetchInvoiceBranding(tenantId).then(setBranding).catch(() => {});
  }, [tenantId]);

  // originalOrderId → its returns (newest first). A return only ever points at
  // its own source's bills (b2c → POS bill, b2b → B2B invoice).
  const returnsByOrder = useMemo(() => {
    const map = new Map<string, ReturnDoc[]>();
    for (const r of [...returns, ...b2bReturns]) {
      const arr = map.get(r.originalOrderId) || [];
      arr.push(r);
      map.set(r.originalOrderId, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => (returnDateStr(b) > returnDateStr(a) ? 1 : -1));
    }
    return map;
  }, [returns, b2bReturns]);

  const loading = loadingOrders || loadingReturns || loadingB2bReturns;

  useEffect(() => {
    if (!tenantId || loading) return;
    const ids = [...new Set(orders
      .filter(o => o.retailerId && !recordedMobile(o, returnsByOrder.get(o.id) || []))
      .map(o => o.retailerId as string))]
      .filter(id => !requestedRetailers.current.has(id));
    if (ids.length === 0) return;
    ids.forEach(id => requestedRetailers.current.add(id));
    Promise.all(ids.map(id =>
      getDoc(getTenantDoc(db, tenantId, 'retailers', id))
        .then(snap => [id, snap.exists() ? phoneOf((snap.data() as { number?: unknown }).number) : ''] as const)
        .catch(() => [id, ''] as const),
    )).then(entries => setRetailerMobiles(prev => ({ ...prev, ...Object.fromEntries(entries) })));
  }, [tenantId, loading, orders, returnsByOrder]);

  const dateRange = useMemo(
    () => resolveSalesReturnDateRange(datePreset, customFrom, customTo),
    [datePreset, customFrom, customTo],
  );

  // The table's records — and exactly what both exports use, in this order.
  const rows = useMemo(() => {
    return orders
      .map(o => {
        const rets = returnsByOrder.get(o.id) || [];
        const latest = rets[0];
        return {
          order: o,
          returns: rets,
          // Credit notes for Download Credit Notes: with a Return Date range, only
          // those inside it (existing order kept); otherwise all of the bill's.
          docReturns: dateRange && dateField === 'return'
            ? rets.filter(r => dayInRange(isoDay(r.returnDate, r.createdAt), dateRange))
            : rets,
          // Prefer the cumulative linkage total; fall back to summing the returns.
          returnedAmount: Number(o.returnTotal ?? rets.reduce((s, r) => s + Number(r.returnTotal || 0), 0)),
          latestReturnDate: latest ? returnDateStr(latest) : '—',
          mobile: recordedMobile(o, rets) || (o.retailerId ? retailerMobiles[o.retailerId] || '' : ''),
          status: rets.length > 0 && rets.every(r => (r.status || 'completed') === 'completed') ? 'Completed' : 'Processed',
        };
      })
      .filter(r => {
        if (typeFilter !== 'all' && (isB2BGstInvoice(r.order) ? 'b2b' : 'pos') !== typeFilter) return false;
        if (dateRange) {
          // Return Date: the bill shows when at least one of its credit notes is in range.
          if (dateField === 'return' ? r.docReturns.length === 0
            : !dayInRange(isoDay(r.order.invoiceDate, r.order.createdAt), dateRange)) return false;
        }
        return matchesSalesReturnSearch(searchTerm, {
          billNo: r.order.orderNumber,
          customer: r.order.retailerName,
          mobile: r.mobile,
          creditNotes: r.returns.map(x => x.returnNumber),
        });
      })
      .sort((a, b) => (b.latestReturnDate > a.latestReturnDate ? 1 : -1));
  }, [orders, returnsByOrder, searchTerm, retailerMobiles, typeFilter, dateField, dateRange]);

  const filtersActive = searchTerm.trim() !== '' || datePreset !== 'all' || typeFilter !== 'all';
  function resetFilters() {
    setSearchTerm('');
    setDateField('return');
    setDatePreset('all');
    setCustomFrom('');
    setCustomTo('');
    setTypeFilter('all');
  }

  // ── Credit Note print (shared POS print portal + PosInvoicePreview) ────────
  function printCreditNote(order: SalesOrder, ret: ReturnDoc) {
    setPrintPayload({ order, ret });
    document.body.classList.add('pos-printing');
    const cleanup = () => {
      window.removeEventListener('afterprint', cleanup);
      document.body.classList.remove('pos-printing');
    };
    window.addEventListener('afterprint', cleanup);
    // Let the portal render the selected return before invoking print.
    setTimeout(() => window.print(), 80);
  }

  // B2B credit note: the GST credit-note layout in the shared B2B print window.
  function printB2BCreditNote(ret: ReturnDoc) {
    openInvoicePrintWindow(renderB2BCreditNoteHtml(ret, branding));
  }

  const invoiceCart = (lineItems: any[] | undefined, isReturn: boolean) =>
    (lineItems || []).map((li: any) => ({
      name: li.productName,
      mfgCompany: li.mfgCompany,
      batchNo: li.batchNo,
      expDate: li.expDate,
      gstPct: li.gstPct,
      unit: li.unit,
      baseUnit: li.unit,
      cartQuantity: isReturn ? li.returnQty : li.quantity,
      cartTotal: li.amount,
      sellingPrice: li.mrp,
      maxRetailPrice: li.mrp,
    }));

  // The POS CREDIT NOTE exactly as the Print button renders it — shared with the
  // combined-PDF export so both always produce the same document.
  const posCreditNoteProps = (order: SalesOrder, ret: ReturnDoc, brand: typeof branding) => ({
    cart: invoiceCart(ret.lineItems, true),
    customer: {
      name: ret.customerName || order.retailerName,
      phone: ret.phoneNumber || order.phoneNumber,
      address: ret.address || order.address,
      pin: ret.pin || order.pin,
      taluka: ret.taluka || order.taluka,
      district: ret.district || order.district,
    },
    branding: brand,
    billNumber: ret.returnNumber || '',
    originalBillNumber: order.orderNumber,
    documentTitle: 'CREDIT NOTE',
    grandTotal: Number(ret.returnTotal || 0),
    billFormat,
    invoiceDate: ret.returnDate,
    modeOfPayment: ret.refundMethod || 'Cash',
    L,
  });

  // ── Exports — always from `rows`: the current search result, in table order ──
  useEffect(() => {
    if (!tableMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!tableMenuRef.current?.contains(e.target as Node)) setTableMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setTableMenuOpen(false); };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [tableMenuOpen]);

  async function exportTable(format: SalesReturnTableFormat) {
    setTableMenuOpen(false);
    if (exportingRef.current) return;
    if (rows.length === 0) { showToast(t('salesReturns.export_none'), 'error'); return; }
    exportingRef.current = true;
    setTableExporting(true);
    try {
      await new Promise(resolve => setTimeout(resolve, 0)); // let the spinner paint
      const data: SalesReturnExportRow[] = rows.map(r => ({
        billNo: r.order.orderNumber || 'N/A',
        type: isB2BGstInvoice(r.order) ? 'B2B' : 'POS',
        customer: r.order.retailerName || 'Walk-in',
        mobile: r.mobile,
        billDate: toDateStr(r.order),
        billAmount: Number(r.order.grandTotal || 0),
        returnedAmount: r.returnedAmount,
        creditNotes: r.returns.map(x => x.returnNumber).filter(Boolean).join(', '),
        returnDate: r.latestReturnDate,
        status: r.status,
      }));
      await downloadSalesReturnsTable(format, data);
    } catch (e) {
      console.error('Sales Returns export failed', e);
      showToast(t('salesReturns.export_failed'), 'error');
    } finally {
      exportingRef.current = false;
      setTableExporting(false);
    }
  }

  async function exportReturnDocuments() {
    if (exportingRef.current) return;
    if (rows.length === 0) { showToast(t('salesReturns.export_none'), 'error'); return; }
    exportingRef.current = true;
    setDocProgress({ done: 0, total: 0 });
    try {
      const brand = branding ?? (tenantId ? await fetchInvoiceBranding(tenantId).catch(() => null) : null);
      // Table order; within a bill, its credit notes in the order View lists them
      // — only the in-range ones when a Return Date range is applied.
      const docs: ReturnDocument[] = [];
      for (const r of rows) {
        for (const ret of r.docReturns) {
          const label = `${ret.returnNumber || ret.id} (${r.order.orderNumber || 'N/A'})`;
          if (ret.channel === 'b2b') {
            docs.push({ kind: 'b2b', label, html: renderB2BCreditNoteHtml(ret, brand) });
          } else {
            docs.push({ kind: 'pos', label, billFormat, element: <PosInvoicePreview {...posCreditNoteProps(r.order, ret, brand)} /> });
          }
        }
      }
      if (docs.length === 0) { showToast(t('salesReturns.export_none'), 'error'); return; }
      const res = await downloadReturnDocumentsPdf(docs, (done, total) => setDocProgress({ done, total }));
      if (res.failed.length > 0) showToast(`${t('salesReturns.export_docs_partial')}: ${res.failed.join(', ')}`, 'error', 9000);
      else showToast(`${res.fileName} · ${res.count}`, 'success');
    } catch (e) {
      console.error('Return documents export failed', e);
      showToast(t('salesReturns.export_failed'), 'error');
    } finally {
      exportingRef.current = false;
      setDocProgress(null);
    }
  }

  const busy = tableExporting || docProgress !== null;

  return (
    <div className="animate-fade-in" style={{ maxWidth: fullWidth ? 'none' : '1400px', margin: '0 auto' }}>
      {/* Header */}
      <div style={{ marginBottom: '1.5rem', display: 'flex', flexWrap: 'wrap', gap: '1rem', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h1 className="primary-gradient-text" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem' }}>
            <RotateCcw size={30} /> {t('salesReturns.title')}
          </h1>
          <p style={{ color: 'var(--text-secondary)' }}>{t('salesReturns.subtitle')}</p>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
          <span style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)' }}>{L('bill_format')}</span>
          {(['A5', 'A4'] as const).map(f => (
            <button key={f} onClick={() => setBillFormat(f)}
              style={{ padding: '0.35rem 0.9rem', borderRadius: '8px', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer', border: '1px solid var(--surface-border)', background: billFormat === f ? 'var(--primary)' : 'var(--surface-base)', color: billFormat === f ? '#fff' : 'var(--text-secondary)' }}>
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* Search */}
      <div className="glass-panel sr-toolbar" style={{ padding: '1rem', marginBottom: '1rem' }}>
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: '400px' }}>
            <Search size={18} style={{ position: 'absolute', left: '1rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
            <input type="text" className="input-field" style={{ paddingLeft: '2.5rem', paddingRight: '2.4rem', margin: 0 }}
              placeholder={t('salesReturns.search_ph')} value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
            {searchTerm && (
              <button type="button" className="sr-search-clear" onClick={() => setSearchTerm('')}
                title={t('salesReturns.clear_search')} aria-label={t('salesReturns.clear_search')}>
                <X size={15} />
              </button>
            )}
          </div>
          <span style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem' }}>{rows.length} {t('salesReturns.records')}</span>

          {/* Exports — what the table shows, in its order */}
          <div className="sr-export-group">
            <div ref={tableMenuRef} className="sr-export-anchor">
              <button type="button" className="sr-export-btn sr-export-btn--outline"
                onClick={() => setTableMenuOpen(open => !open)}
                disabled={busy || loading || rows.length === 0}
                title={rows.length === 0 ? t('salesReturns.export_none') : t('salesReturns.export_table_hint')}
                aria-haspopup="menu" aria-expanded={tableMenuOpen}>
                {tableExporting
                  ? <><Loader2 size={16} className="spin" /> {t('salesReturns.exporting')}</>
                  : <><Download size={16} /> {t('salesReturns.export_table')} <span className="sr-export-sep" aria-hidden="true" /> <ChevronDown size={15} className="sr-export-chevron" /></>}
              </button>
              {tableMenuOpen && rows.length > 0 && (
                <div role="menu" className="sr-export-menu">
                  <div className="sr-export-menu-head">{rows.length} {t('salesReturns.records')}</div>
                  {TABLE_EXPORT_OPTIONS.map(({ format, labelKey, Icon }) => (
                    <button key={format} type="button" role="menuitem" className="sr-export-option" onClick={() => exportTable(format)}>
                      <span className="sr-export-option-icon" data-format={format}><Icon size={16} /></span>
                      <span className="sr-export-option-label">{t(labelKey)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button type="button" className="sr-export-btn sr-export-btn--solid" onClick={exportReturnDocuments}
              disabled={busy || loading || rows.length === 0}
              title={rows.length === 0 ? t('salesReturns.export_none') : t('salesReturns.export_documents_hint')}>
              {docProgress
                ? <><Loader2 size={16} className="spin" /> {t('salesReturns.creating_pdf')} {docProgress.total ? `${docProgress.done}/${docProgress.total}` : ''}</>
                : <><FileDown size={16} /> {t('salesReturns.export_documents')}</>}
            </button>
          </div>
        </div>

        {/* Filters — date (on the chosen field) and return type */}
        <div className="sr-filters">
          <label className="sr-field" title={t('salesReturns.filter_date_field')}>
            <CalendarDays size={15} />
            <select value={dateField} onChange={e => setDateField(e.target.value as SalesReturnDateField)}
              aria-label={t('salesReturns.filter_date_field')}>
              <option value="return">{t('salesReturns.return_date')}</option>
              <option value="bill">{t('salesReturns.bill_date')}</option>
            </select>
          </label>

          <div className="sr-seg" role="group" aria-label={t('salesReturns.filter_date_field')}>
            {DATE_PRESETS.map(p => (
              <button key={p.key} type="button" className="sr-seg-btn" aria-pressed={datePreset === p.key}
                onClick={() => setDatePreset(p.key)}>
                {t(p.labelKey)}
              </button>
            ))}
          </div>

          {datePreset === 'custom' && (
            <div className="sr-custom-range">
              <label className="sr-field">
                <span className="sr-field-label">{t('salesReturns.date_from')}</span>
                <input type="date" value={customFrom} max={customTo || undefined} onChange={e => setCustomFrom(e.target.value)} />
              </label>
              <span className="sr-range-dash" aria-hidden="true">–</span>
              <label className="sr-field">
                <span className="sr-field-label">{t('salesReturns.date_to')}</span>
                <input type="date" value={customTo} min={customFrom || undefined} onChange={e => setCustomTo(e.target.value)} />
              </label>
            </div>
          )}

          <div className="sr-seg" role="group" aria-label={t('salesReturns.type')}>
            {TYPE_FILTERS.map(f => (
              <button key={f.key} type="button" className="sr-seg-btn" aria-pressed={typeFilter === f.key}
                onClick={() => setTypeFilter(f.key)}>
                {t(f.labelKey)}
              </button>
            ))}
          </div>

          {filtersActive && (
            <button type="button" className="sr-reset" onClick={resetFilters}>
              <X size={14} /> {t('salesReturns.reset_filters')}
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="glass-panel" style={{ overflowX: 'auto' }}>
        {loading ? (
          <div style={{ textAlign: 'center', padding: '4rem', color: 'var(--text-secondary)' }}>
            <Loader2 size={40} className="spin" style={{ margin: '0 auto 1rem', opacity: 0.5 }} />
            <p>{t('salesReturns.loading')}</p>
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', whiteSpace: 'nowrap' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--surface-border)', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                <th style={{ padding: '1rem', fontWeight: 600 }}>{t('salesReturns.bill_no')}</th>
                <th style={{ padding: '1rem', fontWeight: 600 }}>{t('salesReturns.type')}</th>
                <th style={{ padding: '1rem', fontWeight: 600 }}>{t('salesReturns.customer')}</th>
                <th style={{ padding: '1rem', fontWeight: 600 }}>{t('salesReturns.mobile')}</th>
                <th style={{ padding: '1rem', fontWeight: 600 }}>{t('salesReturns.bill_date')}</th>
                <th style={{ padding: '1rem', fontWeight: 600, textAlign: 'right' }}>{t('salesReturns.bill_amount')}</th>
                <th style={{ padding: '1rem', fontWeight: 600, textAlign: 'right' }}>{t('salesReturns.returned_amount')}</th>
                <th style={{ padding: '1rem', fontWeight: 600 }}>{t('salesReturns.return_date')}</th>
                <th style={{ padding: '1rem', fontWeight: 600 }}>{t('salesReturns.status')}</th>
                <th style={{ padding: '1rem', fontWeight: 600, textAlign: 'center' }}>{t('salesReturns.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-tertiary)' }}>
                    <RotateCcw size={44} style={{ margin: '0 auto 1rem', opacity: 0.2, display: 'block' }} />
                    <p>{filtersActive && orders.length > 0 ? t('salesReturns.empty_filtered') : t('salesReturns.empty')}</p>
                  </td>
                </tr>
              ) : rows.map(({ order, returns: rets, returnedAmount, latestReturnDate, mobile, status }) => (
                <tr key={order.id} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                  <td style={{ padding: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>{order.orderNumber || 'N/A'}</td>
                  <td style={{ padding: '1rem' }}>
                    {isB2BGstInvoice(order) ? (
                      <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '99px', background: 'rgba(139,92,246,0.15)', color: '#a78bfa', fontWeight: 600 }}>{t('salesReturns.type_b2b')}</span>
                    ) : (
                      <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '99px', background: 'rgba(16,185,129,0.12)', color: '#10b981', fontWeight: 600 }}>{t('salesReturns.type_pos')}</span>
                    )}
                  </td>
                  <td style={{ padding: '1rem', color: 'var(--text-secondary)' }}>{order.retailerName || 'Walk-in'}</td>
                  <td style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{mobile || '—'}</td>
                  <td style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{toDateStr(order)}</td>
                  <td style={{ padding: '1rem', textAlign: 'right', color: 'var(--text-primary)' }}>{fmtINR(Number(order.grandTotal || 0))}</td>
                  <td style={{ padding: '1rem', textAlign: 'right', fontWeight: 700, color: '#f59e0b' }}>{fmtINR(returnedAmount)}</td>
                  <td style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>{latestReturnDate}{rets.length > 1 ? ` · ${rets.length} CNs` : ''}</td>
                  <td style={{ padding: '1rem' }}>
                    <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '99px', background: 'rgba(16,185,129,0.12)', color: '#10b981', fontWeight: 600 }}>{status}</span>
                  </td>
                  <td style={{ padding: '1rem', textAlign: 'center' }}>
                    <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'center' }}>
                      <button onClick={() => setSelected(order)} title={t('salesReturns.view')}
                        style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', padding: '0.3rem 0.7rem', background: 'rgba(99,102,241,0.15)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.3)', borderRadius: '8px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, fontFamily: 'inherit' }}>
                        <FileText size={13} /> {t('salesReturns.view')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Detail modal — original invoice + all linked returns ─────────────── */}
      {selected && (
        <div style={{ position: 'fixed', inset: 0, background: 'hsla(220,30%,4%,0.72)', backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)', zIndex: 1000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '2rem 1rem', overflowY: 'auto' }}
          onClick={() => setSelected(null)}>
          <div className="glass-panel" style={{ maxWidth: '1000px', width: '100%', padding: '1.5rem', borderRadius: '16px' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem', gap: '1rem' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.25rem' }}>{selected.orderNumber}</h2>
                <p style={{ margin: '0.25rem 0 0', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                  {selected.retailerName || 'Walk-in'} · {toDateStr(selected)} · {fmtINR(Number(selected.grandTotal || 0))}
                </p>
              </div>
              <button onClick={() => setSelected(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)' }}><X size={22} /></button>
            </div>

            {/* B2B GST invoice: money position + the saved GST invoice layout via the
                existing B2B reprint utility (POS layout below is not used for B2B). */}
            {isB2BGstInvoice(selected) && (() => {
              const bal = b2bInvoiceBalance(selected);
              const cell = (label: string, value: string, color?: string) => (
                <div>
                  <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>{label}</div>
                  <div style={{ fontWeight: 700, color }}>{value}</div>
                </div>
              );
              return (
                <div style={{ marginBottom: '1.5rem' }}>
                  <div style={{ fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.04em', color: 'var(--text-secondary)', textTransform: 'uppercase', marginBottom: '0.5rem' }}>
                    {t('salesReturns.original_invoice')}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', background: 'var(--surface-base)', border: '1px solid var(--surface-border)', borderRadius: '12px', padding: '0.85rem 1rem' }}>
                    {cell(t('b2bReturn.invoice_total'), fmtINR(bal.invoiceTotal))}
                    {cell(t('salesReturns.returned_amount'), fmtINR(bal.returned), '#f59e0b')}
                    {cell(t('salesReturns.net_invoice'), fmtINR(bal.netTotal))}
                    {cell(t('b2bReturn.paid'), fmtINR(bal.paid), '#10b981')}
                    {cell(t('b2bReturn.outstanding_now'), fmtINR(bal.outstanding), '#ef4444')}
                    <button onClick={() => tenantId && printB2BInvoice(selected.id, tenantId)}
                      style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.4rem 0.85rem', background: 'rgba(16,185,129,0.1)', color: '#10b981', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '8px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, fontFamily: 'inherit' }}>
                      <FileText size={13} /> {t('salesReturns.view_invoice')}
                    </button>
                  </div>
                  {bal.excessCredit > 0 && (
                    <div style={{ marginTop: '0.5rem', fontSize: '0.8rem', color: '#f59e0b' }}>
                      {t('salesReturns.account_credit', { amount: fmtINR(bal.excessCredit) })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Original invoice (reuses the invoice layout; read-only) */}
            {!isB2BGstInvoice(selected) && (
            <div style={{ marginBottom: '1.5rem' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.04em', color: 'var(--text-secondary)', textTransform: 'uppercase', marginBottom: '0.5rem' }}>
                {t('salesReturns.original_invoice')}
              </div>
              <div style={{ background: '#fff', borderRadius: '6px', overflow: 'auto' }}>
                <PosInvoicePreview
                  cart={invoiceCart(selected.lineItems, false)}
                  customer={{ name: selected.retailerName, phone: selected.phoneNumber, address: selected.address, pin: selected.pin, taluka: selected.taluka, district: selected.district }}
                  branding={branding}
                  billNumber={selected.orderNumber || ''}
                  grandTotal={Number(selected.grandTotal || 0)}
                  billFormat={billFormat}
                  invoiceDate={selected.invoiceDate}
                  modeOfPayment={selected.paymentMethod || 'Cash'}
                  L={L}
                />
              </div>
            </div>
            )}

            {/* Linked returns */}
            <div style={{ fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.04em', color: 'var(--text-secondary)', textTransform: 'uppercase', marginBottom: '0.5rem' }}>
              {t('salesReturns.linked_returns')}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {(returnsByOrder.get(selected.id) || []).map(ret => (
                <div key={ret.id} style={{ border: '1px solid var(--surface-border)', borderRadius: '12px', padding: '1rem', background: 'var(--surface-base)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
                    <div>
                      <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                        {t('salesReturns.credit_note')} {ret.returnNumber}
                        <span style={{ marginLeft: '0.5rem', fontSize: '0.7rem', padding: '2px 8px', borderRadius: '99px', background: 'rgba(16,185,129,0.12)', color: '#10b981', fontWeight: 700 }}>{ret.status || 'completed'}</span>
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)', marginTop: '0.2rem' }}>
                        {returnDateStr(ret)}{ret.reason ? ` · ${ret.reason}` : ''}{ret.refundMethod ? ` · ${ret.refundMethod}` : ''}
                      </div>
                    </div>
                    <button onClick={() => (ret.channel === 'b2b' ? printB2BCreditNote(ret) : printCreditNote(selected, ret))} className="btn"
                      style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.5rem 1rem', background: 'var(--primary)', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 700, cursor: 'pointer', fontSize: '0.85rem' }}>
                      <Printer size={15} /> {t('salesReturns.print_credit_note')}
                    </button>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--surface-border)', color: 'var(--text-secondary)', textAlign: 'left' }}>
                          <th style={{ padding: '0.4rem' }}>{L('item_description')}</th>
                          <th style={{ padding: '0.4rem' }}>{L('batch_no')}</th>
                          <th style={{ padding: '0.4rem', textAlign: 'center' }}>{t('salesReturns.returned_qty')}</th>
                          <th style={{ padding: '0.4rem', textAlign: 'right' }}>{L('rate')}</th>
                          <th style={{ padding: '0.4rem', textAlign: 'center' }}>{L('gst_pct')}</th>
                          <th style={{ padding: '0.4rem', textAlign: 'right' }}>{t('salesReturns.amount')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ret.lineItems.map((li, i) => (
                          <tr key={i} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                            <td style={{ padding: '0.4rem', fontWeight: 600, color: 'var(--text-primary)' }}>{li.productName}</td>
                            <td style={{ padding: '0.4rem', color: 'var(--text-secondary)' }}>{li.batchNo || '—'}</td>
                            <td style={{ padding: '0.4rem', textAlign: 'center' }}>{li.returnQty}</td>
                            <td style={{ padding: '0.4rem', textAlign: 'right' }}>{fmtINR(Number((ret.channel === 'b2b' ? li.unitValue : li.mrp) || 0))}</td>
                            <td style={{ padding: '0.4rem', textAlign: 'center' }}>{typeof li.gstPct === 'number' ? li.gstPct : 5}%</td>
                            <td style={{ padding: '0.4rem', textAlign: 'right', fontWeight: 700 }}>{fmtINR(Number(li.amount || 0))}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr style={{ fontWeight: 800 }}>
                          <td colSpan={5} style={{ padding: '0.5rem 0.4rem', textAlign: 'right' }}>{t('salesReturns.return_total')}</td>
                          <td style={{ padding: '0.5rem 0.4rem', textAlign: 'right', color: '#f59e0b' }}>{fmtINR(Number(ret.returnTotal || 0))}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {ret.notes && <div style={{ marginTop: '0.6rem', fontSize: '0.8rem', color: 'var(--text-tertiary)' }}>{t('salesReturns.notes')}: {ret.notes}</div>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Credit Note print portal — reuses the shared #pos-print-root + PosInvoicePreview */}
      {printPayload && createPortal(
        <div id="pos-print-root">
          <PosInvoicePreview {...posCreditNoteProps(printPayload.order, printPayload.ret, branding)} />
        </div>,
        document.body,
      )}
    </div>
  );
}
