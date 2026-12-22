import { useState, useEffect, useMemo, useRef } from 'react';
import { query, onSnapshot, orderBy } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { getTenantCollection } from '../utils/tenantPath';
import { logAudit } from '../utils/auditLog';
import {
  History, Search, X, TrendingUp, TrendingDown, Package, Loader2, Undo2,
  Download, ChevronDown, FileText, FileSpreadsheet, FileType,
} from 'lucide-react';
import {
  KIND_META, MOVEMENT_FILTERS, buildMovementRows, countByFilter, normalizeDayRange,
  selectMovementRowsIgnoringType, matchesMovementFilter, summarizeMovements,
  type MovementFilter, type ReturnLink, type StockMovementRecord,
} from '../utils/stockMovementList';
import { downloadStockMovements, type StockMovementExportFormat, type StockMovementExportRow } from '../utils/stockMovementsExport';

// ── Helpers ───────────────────────────────────────────────────────────────────

const fmtDate = (s: string) => {
  if (!s) return '—';
  const [y, m, d] = s.split('-');
  return `${d}-${m}-${y}`;
};

const fmtQty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

const EXPORT_OPTIONS: { format: StockMovementExportFormat; label: string; Icon: typeof FileText }[] = [
  { format: 'pdf', label: 'PDF', Icon: FileText },
  { format: 'excel', label: 'Excel (.xlsx)', Icon: FileSpreadsheet },
  { format: 'csv', label: 'CSV', Icon: FileType },
];

// ── Component ─────────────────────────────────────────────────────────────────

export default function StockMovementPage() {
  const { tenantId, currentUser, userName, userRole } = useAuth();
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [returnLinks, setReturnLinks] = useState<Map<string, ReturnLink>>(new Map());
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<MovementFilter>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!tenantId) return;
    const unsub = onSnapshot(
      query(
        getTenantCollection(db, tenantId, 'stockMovements'),
        orderBy('createdAt', 'desc'),
      ),
      snap => {
        setMovements(snap.docs.map(d => ({ id: d.id, ...d.data() } as StockMovementRecord)));
        setLoading(false);
      },
      err => { console.error(err); setLoading(false); },
    );
    return () => unsub();
  }, [tenantId]);

  // Sales-return movements carry the credit note, not the invoice it was raised
  // against; the return document has it. Read-only, and optional: if it can't
  // be read the rows still show, without the original invoice.
  useEffect(() => {
    if (!tenantId) return;
    const unsub = onSnapshot(
      getTenantCollection(db, tenantId, 'returns'),
      snap => {
        const map = new Map<string, ReturnLink>();
        snap.docs.forEach(d => {
          const r = d.data() as { channel?: string; originalOrderNumber?: string };
          map.set(d.id, { channel: r.channel, originalOrderNumber: r.originalOrderNumber });
        });
        setReturnLinks(map);
      },
      err => console.warn('[StockMovement] Return details unavailable:', err),
    );
    return () => unsub();
  }, [tenantId]);

  const rows = useMemo(() => buildMovementRows(movements, returnLinks), [movements, returnLinks]);
  const range = normalizeDayRange(dateFrom, dateTo);

  // Search + dates first (drives the per-type counts), then the type filter.
  const matched = useMemo(
    () => selectMovementRowsIgnoringType(rows, { search, filter: 'all', from: dateFrom, to: dateTo }),
    [rows, search, dateFrom, dateTo],
  );
  const filtered = useMemo(() => matched.filter(r => matchesMovementFilter(r.kind, typeFilter)), [matched, typeFilter]);
  const typeCounts = useMemo(() => countByFilter(matched), [matched]);
  const stats = useMemo(() => summarizeMovements(filtered), [filtered]);

  const anyFilterActive = search.trim() !== '' || typeFilter !== 'all' || dateFrom !== '' || dateTo !== '';
  const clearAll = () => { setSearch(''); setTypeFilter('all'); setDateFrom(''); setDateTo(''); };

  // ── Export: the rows shown, in table order ────────────────────────────────
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  /** Active filters, worded for the PDF heading (describes state only). */
  const filterSummary = () => [
    typeFilter !== 'all' ? `Type: ${MOVEMENT_FILTERS.find(f => f.value === typeFilter)?.label}` : '',
    range.from || range.to ? `Date: ${range.from ? fmtDate(range.from) : 'start'} to ${range.to ? fmtDate(range.to) : 'today'}` : '',
    search.trim() ? `Search: "${search.trim()}"` : '',
  ].filter(Boolean).join(' · ');

  const exportList = async (format: StockMovementExportFormat) => {
    setMenuOpen(false);
    if (exportingRef.current) return;
    if (filtered.length === 0) { alert('No movements to export with the current filters.'); return; }
    exportingRef.current = true;
    setExporting(true);
    try {
      await new Promise(resolve => setTimeout(resolve, 0)); // let the spinner paint
      const exportRows: StockMovementExportRow[] = filtered.map(r => ({
        date: r.date,
        type: r.label,
        source: r.m.sourceType || '',
        reference: r.m.sourceNumber || '',
        againstInvoice: r.originalInvoice,
        product: r.m.productName || '',
        batch: r.m.batchNumber || '',
        qtyIn: r.qtyIn,
        qtyOut: r.qtyOut,
        remainingBatch: r.m.remainingBatchQty ?? null,
        remainingTotal: r.m.remainingStock ?? null,
      }));
      const summary = `${exportRows.length} movement${exportRows.length === 1 ? '' : 's'} · Purchased ${fmtQty(stats.purchasesNet)} · Returned ${fmtQty(stats.returnedIn)} · Sold ${fmtQty(stats.soldOut)} · Net ${stats.net >= 0 ? '+' : ''}${fmtQty(stats.net)}`;
      await downloadStockMovements(format, exportRows, filterSummary(), summary);
      logAudit({ db, tenantId: tenantId!, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown', module: 'Inventory', action: 'Export', entityName: `${exportRows.length} stock movement(s)`, description: `Exported Stock Movement History (${format.toUpperCase()}) · ${exportRows.length} row(s)${filterSummary() ? ` · ${filterSummary()}` : ''}` });
    } catch (e) {
      console.error('Stock movement export failed', e);
      alert('Export failed. Please try again.');
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  const supplierNote = stats.supplierReturned > 0 ? `${fmtQty(stats.purchasedIn)} bought − ${fmtQty(stats.supplierReturned)} sent back to suppliers` : '';
  const returnNote = stats.returnedIn > 0
    ? `POS ${fmtQty(stats.returnedPos)} · B2B ${fmtQty(stats.returnedB2b)} · ${stats.creditNotes} credit note${stats.creditNotes === 1 ? '' : 's'}`
    : '';
  const saleNote = stats.soldOut > 0 ? `POS ${fmtQty(stats.soldPos)} · B2B ${fmtQty(stats.soldB2b)}` : '';

  return (
    <div className="animate-fade-in">

      {/* Header */}
      <div style={{ marginBottom: '1.5rem' }}>
        <h1 className="primary-gradient-text" style={{ fontSize: '1.8rem', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.25rem' }}>
          <History size={28} /> Stock Movement History
        </h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
          Complete audit trail of every inventory movement — purchases, POS sales, B2B invoices and sales returns.
        </p>
      </div>

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.85rem', marginBottom: '1.25rem' }}>
        {[
          { label: 'Total Movements', value: stats.count.toLocaleString('en-IN'), color: 'var(--primary-light)', icon: <Package size={16} />, note: '' },
          { label: 'Units In (Purchase)', value: fmtQty(stats.purchasesNet), color: '#10b981', icon: <TrendingUp size={16} />, note: supplierNote },
          { label: 'Units Returned (Sales Return)', value: fmtQty(stats.returnedIn), color: '#0d9488', icon: <Undo2 size={16} />, note: returnNote },
          { label: 'Units Out (Sales)', value: fmtQty(stats.soldOut), color: '#f59e0b', icon: <TrendingDown size={16} />, note: saleNote },
          { label: 'Net Movement', value: (stats.net >= 0 ? '+' : '') + fmtQty(stats.net), color: stats.net >= 0 ? '#10b981' : '#ef4444', icon: <History size={16} />, note: 'In + returned − out' },
        ].map(s => (
          <div key={s.label} style={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderLeft: `4px solid ${s.color}`, borderRadius: '12px', padding: '1rem' }}>
            <div style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: s.color, marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
              {s.icon} {s.label}
            </div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800 }}>{s.value}</div>
            {s.note && <div style={{ fontSize: '0.7rem', color: 'var(--text-tertiary)', marginTop: '0.2rem' }}>{s.note}</div>}
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="sr-toolbar" style={{ display: 'flex', gap: '0.65rem', marginBottom: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 220px' }}>
          <Search size={15} style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
          <input type="text" className="input-field" style={{ paddingLeft: '2.25rem', paddingRight: '2rem', margin: 0 }}
            placeholder="Search product, batch, invoice or credit note…" aria-label="Search product, batch, invoice, credit note, source or type"
            value={search} onChange={e => setSearch(e.target.value)} />
          {search && (
            <button type="button" onClick={() => setSearch('')} title="Clear search" aria-label="Clear search"
              style={{ position: 'absolute', right: '0.5rem', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)', display: 'flex' }}>
              <X size={14} />
            </button>
          )}
        </div>
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }} role="group" aria-label="Movement type">
          {MOVEMENT_FILTERS.map(f => (
            <button key={f.value} type="button" onClick={() => setTypeFilter(f.value)} aria-pressed={typeFilter === f.value} title={f.title}
              className={typeFilter === f.value ? 'btn btn-primary' : 'btn btn-secondary'}
              style={{ padding: '0.3rem 0.75rem', fontSize: '0.78rem' }}>
              {f.label} ({typeCounts[f.value].toLocaleString('en-IN')})
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="date" className="input-field" style={{ margin: 0, width: '140px', fontSize: '0.82rem' }} value={dateFrom} max={dateTo || undefined}
            onChange={e => setDateFrom(e.target.value)} title="From date (inclusive)" aria-label="From date" />
          <span style={{ color: 'var(--text-tertiary)', fontSize: '0.8rem' }}>to</span>
          <input type="date" className="input-field" style={{ margin: 0, width: '140px', fontSize: '0.82rem' }} value={dateTo} min={dateFrom || undefined}
            onChange={e => setDateTo(e.target.value)} title="To date (inclusive)" aria-label="To date" />
          {(dateFrom || dateTo) && (
            <button type="button" onClick={() => { setDateFrom(''); setDateTo(''); }} title="Clear dates" aria-label="Clear dates"
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)', display: 'flex' }}>
              <X size={14} />
            </button>
          )}
        </div>
        {anyFilterActive && (
          <button type="button" className="sr-reset" onClick={clearAll} style={{ marginLeft: 0 }} title="Clear search and every filter">
            <X size={14} /> Clear all
          </button>
        )}
        <span aria-live="polite" style={{ marginLeft: 'auto', fontSize: '0.78rem', color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
          {filtered.length !== rows.length
            ? `${filtered.length.toLocaleString('en-IN')} of ${rows.length.toLocaleString('en-IN')} records`
            : `${rows.length.toLocaleString('en-IN')} record${rows.length === 1 ? '' : 's'}`}
        </span>
        <div ref={menuRef} className="sr-export-anchor">
          <button type="button" className="sr-export-btn sr-export-btn--outline" style={{ height: '34px' }}
            onClick={() => setMenuOpen(open => !open)}
            disabled={exporting || loading || filtered.length === 0}
            title={filtered.length === 0 ? 'No movements to export with the current filters' : 'Download the movements shown, in this order, as PDF, Excel or CSV'}
            aria-haspopup="menu" aria-expanded={menuOpen}>
            {exporting
              ? <><Loader2 size={15} className="animate-spin" /> Exporting…</>
              : <><Download size={15} /> Export <span className="sr-export-sep" aria-hidden="true" /> <ChevronDown size={15} className="sr-export-chevron" /></>}
          </button>
          {menuOpen && filtered.length > 0 && (
            <div role="menu" className="sr-export-menu">
              <div className="sr-export-menu-head">{filtered.length.toLocaleString('en-IN')} movement{filtered.length === 1 ? '' : 's'}</div>
              {EXPORT_OPTIONS.map(({ format, label, Icon }) => (
                <button key={format} type="button" role="menuitem" className="sr-export-option" onClick={() => exportList(format)}>
                  <span className="sr-export-option-icon" data-format={format}><Icon size={16} /></span>
                  <span className="sr-export-option-label">{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '4rem' }}><Loader2 className="animate-spin" size={28} style={{ margin: '0 auto' }} /></div>
      ) : filtered.length === 0 ? (
        <div className="glass-panel" style={{ padding: '3rem', textAlign: 'center', borderRadius: '12px', color: 'var(--text-secondary)' }}>
          <History size={36} style={{ margin: '0 auto 0.75rem', opacity: 0.25 }} />
          <div style={{ fontWeight: 600 }}>{movements.length === 0 ? 'No movements yet' : 'No matches found'}</div>
          <div style={{ fontSize: '0.82rem', marginTop: '0.25rem' }}>
            {movements.length === 0
              ? 'Movements are recorded automatically when Purchase Invoices, POS bills, B2B invoices or sales returns are saved.'
              : 'Try adjusting your filters.'}
          </div>
        </div>
      ) : (
        <div className="glass-panel" style={{ overflowX: 'auto', borderRadius: '12px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--surface-border)', color: 'var(--text-secondary)' }}>
                {['Date', 'Type', 'Source', 'Product', 'Batch', 'Qty In', 'Qty Out', 'Remaining (Batch)', 'Remaining (Total)'].map(h => (
                  <th key={h} style={{ padding: '0.7rem 0.85rem', fontWeight: 600, textAlign: ['Qty In', 'Qty Out', 'Remaining (Batch)', 'Remaining (Total)'].includes(h) ? 'right' : 'left', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((r, i) => {
                const { m } = r;
                const tm = KIND_META[r.kind];
                const label = r.kind === 'other' && m.type ? m.type : tm.label;
                return (
                  <tr key={m.id}
                    style={{ borderBottom: '1px solid var(--surface-border)', background: i % 2 === 0 ? 'transparent' : 'var(--surface-raised)' }}
                    onMouseOver={e => (e.currentTarget.style.background = 'hsla(152,60%,40%,0.04)')}
                    onMouseOut={e => (e.currentTarget.style.background = i % 2 === 0 ? 'transparent' : 'var(--surface-raised)')}
                  >
                    <td style={{ padding: '0.6rem 0.85rem', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>{fmtDate(r.date)}</td>
                    <td style={{ padding: '0.6rem 0.85rem' }}>
                      <span style={{ fontSize: '0.72rem', padding: '0.2rem 0.55rem', borderRadius: '999px', fontWeight: 700, color: tm.color, background: tm.bg, whiteSpace: 'nowrap' }}>
                        {label}
                      </span>
                    </td>
                    <td style={{ padding: '0.6rem 0.85rem', whiteSpace: 'nowrap' }}>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{m.sourceType}</div>
                      {m.sourceNumber && <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'monospace' }}>{m.sourceNumber}</div>}
                      {r.originalInvoice && (
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-tertiary)' }}>
                          against <span style={{ fontFamily: 'monospace' }}>{r.originalInvoice}</span>
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '0.6rem 0.85rem' }}>
                      <div style={{ fontWeight: 600 }}>{m.productName}</div>
                    </td>
                    <td style={{ padding: '0.6rem 0.85rem', color: 'var(--text-secondary)', fontFamily: 'monospace', fontSize: '0.78rem' }}>
                      {m.batchNumber || '—'}
                    </td>
                    <td style={{ padding: '0.6rem 0.85rem', textAlign: 'right', fontWeight: 700, color: r.qtyIn > 0 ? tm.color : 'var(--text-tertiary)' }}>
                      {r.qtyIn > 0 ? `+${fmtQty(r.qtyIn)}` : '—'}
                    </td>
                    <td style={{ padding: '0.6rem 0.85rem', textAlign: 'right', fontWeight: 700, color: r.qtyOut > 0 ? '#ef4444' : 'var(--text-tertiary)' }}>
                      {r.qtyOut > 0 ? `-${fmtQty(r.qtyOut)}` : '—'}
                    </td>
                    <td style={{ padding: '0.6rem 0.85rem', textAlign: 'right' }}>{m.remainingBatchQty ?? '—'}</td>
                    <td style={{ padding: '0.6rem 0.85rem', textAlign: 'right', fontWeight: 600 }}>{m.remainingStock ?? '—'}</td>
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
