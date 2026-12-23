import { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { resolveSalesBill } from '../utils/salesReport';
import { billAgeDays, billAgeText, whatsappNumber } from '../utils/paymentReminder';
import { getDocs, addDoc, updateDoc, increment, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';
import { useSalesFilter, fetchSalesOrdersByRetailerIds } from '../hooks/useSalesFilter';
import { fmtINR } from '../utils/gstCalculator';
import {
  Bell, Send, CheckCircle2, Clock, AlertTriangle, Loader2, RefreshCw,
  MessageSquare, Users, List, History, X, Info, SkipForward,
} from 'lucide-react';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Invoice {
  id: string;
  orderNumber: string;
  invoiceDate: string;
  dueDate?: string;
  retailerName: string;
  buyerContact: string;
  netAmount: number;
  status: string;
  paymentStatus?: string;
  modeOfPayment?: string;
  retailerId?: string;
}

interface ReminderRecord {
  id: string;
  orderId: string;
  orderNumber: string;
  retailerId: string;
  retailerName: string;
  outstandingAmount: number;
  channel: 'whatsapp';
  initiatedBy: string;
  initiatedByUid: string;
  status: 'initiated' | 'opened';
  createdAt: any;
}

interface RetailerRow {
  retailerId: string;
  retailerName: string;
  buyerContact: string;
  invoices: Invoice[];
  totalOutstanding: number;
  oldestInvoiceDate: string;
  reminderCount: number;
  lastRemindedAt: Date | null;
  daysSinceLastReminder: number | null;
}

type ViewMode = 'invoice' | 'retailer';
type AgingFilter = 'all' | '0-15' | '15-30' | '30-60' | '60-90' | '90+';
type BulkItemStatus = 'pending' | 'done' | 'skipped';

interface BulkItem {
  inv: Invoice;
  status: BulkItemStatus;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const COOLDOWN_DAYS = 3;

const AGING_BUCKETS: AgingFilter[] = ['all', '0-15', '15-30', '30-60', '60-90', '90+'];

const AGING_LABELS: Record<AgingFilter, string> = {
  'all':   'All',
  '0-15':  '0–15 Days',
  '15-30': '15–30 Days',
  '30-60': '30–60 Days',
  '60-90': '60–90 Days',
  '90+':   '90+ Days',
};

// ── Pure helpers ──────────────────────────────────────────────────────────────

function getAgingDays(inv: Invoice): number {
  // Overdue days when there is a due date, otherwise the invoice's age.
  return billAgeDays(inv) ?? 0;
}

function matchesAging(inv: Invoice, f: AgingFilter): boolean {
  if (f === 'all') return true;
  const days = getAgingDays(inv);
  if (f === '0-15')  return days >= 0  && days <= 14;
  if (f === '15-30') return days >= 15 && days <= 29;
  if (f === '30-60') return days >= 30 && days <= 59;
  if (f === '60-90') return days >= 60 && days <= 89;
  if (f === '90+')   return days >= 90;
  return true;
}

function dueBadge(inv: Invoice): { label: string; color: string } | null {
  if (inv.dueDate) {
    const diff = -getAgingDays(inv);
    if (diff < 0)  return { label: `Overdue ${Math.abs(diff)}d`, color: '#ef4444' };
    if (diff === 0) return { label: 'Due Today', color: '#f59e0b' };
    if (diff <= 7)  return { label: `Due in ${diff}d`, color: '#f59e0b' };
    return { label: `Due in ${diff}d`, color: '#10b981' };
  }
  const days = getAgingDays(inv);
  if (days > 0) return { label: `${days}d old`, color: days > 30 ? '#ef4444' : '#f59e0b' };
  return null;
}

function fmtDate(d: Date | null): string {
  if (!d) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
}

function buildInvoiceMsg(inv: Invoice, bizName: string): string {
  const ageLabel = billAgeText(inv);
  return encodeURIComponent(
    `Dear ${inv.retailerName},\n\n` +
    `Payment reminder from ${bizName}.\n\n` +
    `Invoice No: ${inv.orderNumber}\n` +
    `Invoice Date: ${inv.invoiceDate}\n` +
    `Outstanding: Rs. ${fmtINR(inv.netAmount)}\n` +
    `${ageLabel}\n\n` +
    `Please process payment at your earliest convenience.\n` +
    `Contact us for any queries.\n\nThank you.`
  );
}

function buildRetailerMsg(row: RetailerRow, bizName: string): string {
  const lines = row.invoices
    .slice()
    .sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate))
    .map(inv => `  • Inv ${inv.orderNumber} (${inv.invoiceDate}): Rs. ${fmtINR(inv.netAmount)}`)
    .join('\n');
  return encodeURIComponent(
    `Dear ${row.retailerName},\n\n` +
    `Payment reminder from ${bizName}.\n\n` +
    `You have ${row.invoices.length} outstanding invoice${row.invoices.length !== 1 ? 's' : ''}:\n\n` +
    `${lines}\n\n` +
    `Total Outstanding: Rs. ${fmtINR(row.totalOutstanding)}\n\n` +
    `Please process payment at your earliest convenience.\n` +
    `Contact us for any queries.\n\nThank you.`
  );
}

// ═════════════════════════════════════════════════════════════════════════════
//  Main component
// ═════════════════════════════════════════════════════════════════════════════

export default function PaymentRemindersPage() {
  const { tenantId, tenantData, userRole, currentUser, userName } = useAuth();
  const navigate = useNavigate();
  const isViewOnly = userRole === 'sales' || userRole === 'retailer';
  const { allowedRetailerIds, filterLoading } = useSalesFilter();

  const [invoices, setInvoices]       = useState<Invoice[]>([]);
  const [reminders, setReminders]     = useState<ReminderRecord[]>([]);
  const [loading, setLoading]         = useState(true);
  const [remLoadng, setRemLoading]    = useState(true);
  const [writing, setWriting]         = useState<Set<string>>(new Set());

  const [viewMode, setViewMode]       = useState<ViewMode>('retailer');
  const [agingFilter, setAgingFilter] = useState<AgingFilter>('all');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkQueue, setBulkQueue]     = useState<BulkItem[]>([]);
  const [bulkStep, setBulkStep]       = useState(0);
  const [bulkActive, setBulkActive]   = useState(false);

  const [historyOrderId,    setHistoryOrderId]    = useState<string | null>(null);
  const [historyRetailerId, setHistoryRetailerId] = useState<string | null>(null);

  const bizName = (tenantData as any)?.businessName || 'Your Business';

  // ── Fetch invoices (source of truth = resolveSalesBill) ───────────────────

  const fetchInvoices = useCallback(async () => {
    if (!tenantId || filterLoading) return;
    setLoading(true);
    try {
      let docs;
      if (allowedRetailerIds === null) {
        const snap = await getDocs(getTenantCollection(db, tenantId, 'salesOrders'));
        docs = snap.docs;
      } else {
        docs = await fetchSalesOrdersByRetailerIds(tenantId, allowedRetailerIds);
      }
      const all = docs.flatMap(d => {
        const bill = resolveSalesBill(d.id, d.data());
        if (!bill || bill.outstanding <= 0) return [];
        const raw = d.data() as any;
        return [{
          id: d.id,
          orderNumber: bill.billNumber,
          invoiceDate: bill.date,
          dueDate: raw.dueDate || undefined,
          retailerName: bill.customerName,
          buyerContact: raw.buyerContact || raw.customerPhone || '',
          netAmount: bill.outstanding,
          status: raw.status || '',
          paymentStatus: raw.paymentStatus || '',
          modeOfPayment: raw.modeOfPayment || raw.paymentMethod || '',
          retailerId: raw.retailerId || '',
        } as Invoice];
      });
      setInvoices(all.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate)));
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [tenantId, filterLoading, allowedRetailerIds]);

  // ── Fetch persisted reminder records ──────────────────────────────────────

  const fetchReminders = useCallback(async () => {
    if (!tenantId) return;
    setRemLoading(true);
    try {
      const snap = await getDocs(getTenantCollection(db, tenantId, 'paymentReminders'));
      setReminders(snap.docs.map(d => ({ id: d.id, ...d.data() } as ReminderRecord)));
    } catch (e) { console.error(e); }
    setRemLoading(false);
  }, [tenantId]);

  useEffect(() => { fetchInvoices(); }, [fetchInvoices]);
  useEffect(() => { fetchReminders(); }, [fetchReminders]);

  // ── Reminder lookups ──────────────────────────────────────────────────────

  const remindersByOrder = useMemo(() => {
    const m = new Map<string, ReminderRecord[]>();
    for (const r of reminders) {
      const list = m.get(r.orderId) ?? [];
      list.push(r);
      m.set(r.orderId, list);
    }
    return m;
  }, [reminders]);

  const remindersByRetailer = useMemo(() => {
    const m = new Map<string, ReminderRecord[]>();
    for (const r of reminders) {
      const key = r.retailerId || r.retailerName;
      const list = m.get(key) ?? [];
      list.push(r);
      m.set(key, list);
    }
    return m;
  }, [reminders]);

  function orderReminderInfo(orderId: string) {
    const list = (remindersByOrder.get(orderId) ?? [])
      .slice().sort((a, b) => (b.createdAt?.toDate?.()?.getTime() ?? 0) - (a.createdAt?.toDate?.()?.getTime() ?? 0));
    const lastDate = list[0]?.createdAt?.toDate?.() ?? null;
    const daysSince = lastDate
      ? Math.floor((Date.now() - lastDate.getTime()) / 86400000)
      : null;
    return { count: list.length, lastDate, daysSince };
  }

  function retailerReminderInfo(retailerKey: string) {
    const list = (remindersByRetailer.get(retailerKey) ?? [])
      .slice().sort((a, b) => (b.createdAt?.toDate?.()?.getTime() ?? 0) - (a.createdAt?.toDate?.()?.getTime() ?? 0));
    const lastDate = list[0]?.createdAt?.toDate?.() ?? null;
    const daysSince = lastDate
      ? Math.floor((Date.now() - lastDate.getTime()) / 86400000)
      : null;
    return { count: list.length, lastDate, daysSince };
  }

  // ── Persist reminder record ────────────────────────────────────────────────

  async function writeReminder(inv: Invoice, status: 'initiated' | 'opened') {
    if (!tenantId) return;
    try {
      const docRef = await addDoc(getTenantCollection(db, tenantId, 'paymentReminders'), {
        orderId: inv.id,
        orderNumber: inv.orderNumber,
        retailerId: inv.retailerId ?? '',
        retailerName: inv.retailerName,
        outstandingAmount: inv.netAmount,
        channel: 'whatsapp',
        initiatedBy: userName || 'Staff',
        initiatedByUid: currentUser?.uid ?? '',
        status,
        createdAt: serverTimestamp(),
      });
      // Optimistic update — real createdAt resolved on next fetchReminders
      setReminders(prev => [...prev, {
        id: docRef.id,
        orderId: inv.id,
        orderNumber: inv.orderNumber,
        retailerId: inv.retailerId ?? '',
        retailerName: inv.retailerName,
        outstandingAmount: inv.netAmount,
        channel: 'whatsapp',
        initiatedBy: userName || 'Staff',
        initiatedByUid: currentUser?.uid ?? '',
        status,
        createdAt: { toDate: () => new Date() },
      }]);
    } catch (e) { console.error('Failed to persist reminder:', e); }
  }

  // ── Send reminder actions ─────────────────────────────────────────────────

  async function sendReminder(inv: Invoice, forceSkipCooldown = false) {
    const num = whatsappNumber(inv.buyerContact);
    if (!num) { alert('No valid contact number for this customer.'); return; }

    if (!forceSkipCooldown) {
      const info = orderReminderInfo(inv.id);
      if (info.daysSince !== null && info.daysSince < COOLDOWN_DAYS) {
        const ok = window.confirm(
          `${inv.retailerName} was reminded ${info.daysSince} day(s) ago for this invoice. Send again?`
        );
        if (!ok) return;
      }
    }

    setWriting(prev => new Set([...prev, inv.id]));
    try {
      const win = window.open(`https://wa.me/${num}?text=${buildInvoiceMsg(inv, bizName)}`, '_blank');
      await writeReminder(inv, win !== null ? 'opened' : 'initiated');
    } finally {
      setWriting(prev => { const s = new Set(prev); s.delete(inv.id); return s; });
    }
  }

  async function sendRetailerReminder(row: RetailerRow, forceSkipCooldown = false) {
    const num = whatsappNumber(row.buyerContact);
    if (!num) { alert('No valid contact number for this retailer.'); return; }

    if (!forceSkipCooldown) {
      const info = retailerReminderInfo(row.retailerId);
      if (info.daysSince !== null && info.daysSince < COOLDOWN_DAYS) {
        const ok = window.confirm(
          `${row.retailerName} was reminded ${info.daysSince} day(s) ago. Send consolidated reminder again?`
        );
        if (!ok) return;
      }
    }

    const key = `r_${row.retailerId}`;
    setWriting(prev => new Set([...prev, key]));
    try {
      const win = window.open(`https://wa.me/${num}?text=${buildRetailerMsg(row, bizName)}`, '_blank');
      const status: 'initiated' | 'opened' = win !== null ? 'opened' : 'initiated';
      for (const inv of row.invoices) {
        await writeReminder(inv, status);
      }
    } finally {
      setWriting(prev => { const s = new Set(prev); s.delete(key); return s; });
    }
  }

  const markPaid = async (inv: Invoice) => {
    if (!tenantId) return;
    // A retailer's payment needs a payment entry and updated balances, which the
    // retailer page records. Marking only the bill would leave it outstanding.
    if (inv.retailerId) { navigate(`/worklist/${inv.retailerId}`); return; }
    if (!window.confirm(`Mark Rs. ${fmtINR(inv.netAmount)} as received for ${inv.orderNumber}?`)) return;
    try {
      // netAmount is what is still outstanding, so this settles the bill exactly.
      await updateDoc(getTenantDoc(db, tenantId, 'salesOrders', inv.id), {
        status: 'paid', paymentStatus: 'Paid', amountPaid: increment(inv.netAmount), updatedAt: serverTimestamp(),
      });
      fetchInvoices();
    } catch (e) {
      console.error(e);
      alert('Could not mark this bill as paid. Please try again.');
    }
  };

  // ── Bulk queue ────────────────────────────────────────────────────────────

  function startBulk(items: Invoice[]) {
    if (!items.length) return;
    setBulkQueue(items.map(inv => ({ inv, status: 'pending' })));
    setBulkStep(0);
    setBulkActive(true);
  }

  function bulkOpenWA() {
    const item = bulkQueue[bulkStep];
    if (!item) return;
    const num = whatsappNumber(item.inv.buyerContact);
    if (num) {
      const win = window.open(`https://wa.me/${num}?text=${buildInvoiceMsg(item.inv, bizName)}`, '_blank');
      writeReminder(item.inv, win !== null ? 'opened' : 'initiated');
    }
    setBulkQueue(prev => { const u = [...prev]; u[bulkStep] = { ...u[bulkStep], status: num ? 'done' : 'skipped' }; return u; });
    if (bulkStep < bulkQueue.length - 1) setBulkStep(s => s + 1);
  }

  function bulkSkip() {
    setBulkQueue(prev => { const u = [...prev]; u[bulkStep] = { ...u[bulkStep], status: 'skipped' }; return u; });
    if (bulkStep < bulkQueue.length - 1) setBulkStep(s => s + 1);
  }

  function closeBulk() {
    setBulkActive(false);
    setBulkQueue([]);
    setBulkStep(0);
    setSelectedIds(new Set());
  }

  // ── Derived data ──────────────────────────────────────────────────────────

  const filteredInvoices = useMemo(() =>
    invoices.filter(inv => matchesAging(inv, agingFilter))
      .sort((a, b) => getAgingDays(b) - getAgingDays(a)),
    [invoices, agingFilter]);

  const retailerRows = useMemo<RetailerRow[]>(() => {
    const m = new Map<string, RetailerRow>();
    for (const inv of filteredInvoices) {
      const key = inv.retailerId || inv.retailerName;
      if (!m.has(key)) {
        m.set(key, {
          retailerId: key,
          retailerName: inv.retailerName,
          buyerContact: inv.buyerContact,
          invoices: [],
          totalOutstanding: 0,
          oldestInvoiceDate: inv.invoiceDate,
          reminderCount: 0,
          lastRemindedAt: null,
          daysSinceLastReminder: null,
        });
      }
      const row = m.get(key)!;
      row.invoices.push(inv);
      row.totalOutstanding += inv.netAmount;
      if (inv.invoiceDate < row.oldestInvoiceDate) row.oldestInvoiceDate = inv.invoiceDate;
      if (!row.buyerContact && inv.buyerContact) row.buyerContact = inv.buyerContact;
    }
    // Attach reminder info
    for (const [key, row] of m) {
      const info = retailerReminderInfo(key);
      row.reminderCount = info.count;
      row.lastRemindedAt = info.lastDate;
      row.daysSinceLastReminder = info.daysSince;
    }
    return Array.from(m.values()).sort((a, b) => b.totalOutstanding - a.totalOutstanding);
  }, [filteredInvoices, reminders]);

  const agingCounts = useMemo(() => {
    const r: Record<AgingFilter, { count: number; amount: number }> = {} as any;
    for (const f of AGING_BUCKETS) {
      const matched = invoices.filter(inv => matchesAging(inv, f));
      r[f] = { count: matched.length, amount: matched.reduce((s, i) => s + i.netAmount, 0) };
    }
    return r;
  }, [invoices]);

  const totalOutstanding = invoices.reduce((s, i) => s + i.netAmount, 0);
  const retailerCount    = new Set(invoices.map(i => i.retailerId || i.retailerName)).size;
  const totalReminders   = reminders.length;
  const bucket90amount   = agingCounts['90+']?.amount ?? 0;

  const historyItems = useMemo(() => {
    const list = historyOrderId
      ? (remindersByOrder.get(historyOrderId) ?? [])
      : historyRetailerId
        ? (remindersByRetailer.get(historyRetailerId) ?? [])
        : [];
    return list.slice().sort((a, b) =>
      (b.createdAt?.toDate?.()?.getTime() ?? 0) - (a.createdAt?.toDate?.()?.getTime() ?? 0));
  }, [historyOrderId, historyRetailerId, remindersByOrder, remindersByRetailer]);

  const historyTitle = historyOrderId
    ? `Invoice ${invoices.find(i => i.id === historyOrderId)?.orderNumber ?? '—'}`
    : historyRetailerId
      ? (retailerRows.find(r => r.retailerId === historyRetailerId)?.retailerName ?? historyRetailerId)
      : '';

  // ── Style constants ───────────────────────────────────────────────────────

  const TH: React.CSSProperties = {
    padding: '0.6rem 0.85rem', textAlign: 'left', fontSize: '0.66rem', fontWeight: 700,
    color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.06em',
    borderBottom: '2px solid var(--surface-border)', background: 'var(--surface-raised)',
    whiteSpace: 'nowrap',
  };
  const TD: React.CSSProperties = {
    padding: '0.6rem 0.85rem', borderBottom: '1px solid var(--surface-border)',
    verticalAlign: 'middle', fontSize: '0.84rem',
  };

  const isLoading = loading || remLoadng;
  const displayCount = viewMode === 'invoice' ? filteredInvoices.length : retailerRows.length;
  const bulkDone = bulkQueue.filter(i => i.status === 'done').length;
  const bulkSkipped = bulkQueue.filter(i => i.status === 'skipped').length;
  const bulkAllDone = bulkQueue.length > 0 && bulkQueue.every(i => i.status !== 'pending');
  const currentBulkItem = bulkQueue[bulkStep] ?? null;

  // ══════════════════════════════════════════════════════════════════════════
  //  Render
  // ══════════════════════════════════════════════════════════════════════════

  return (
    <div className="animate-fade-in" style={{ width: '100%' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '2rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 className="primary-gradient-text" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.25rem' }}>
            <Bell size={28} /> Payment Reminders
          </h1>
          <p style={{ color: 'var(--text-secondary)' }}>Track outstanding invoices and send WhatsApp payment reminders</p>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button
            onClick={() => { fetchInvoices(); fetchReminders(); }}
            style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.55rem 1rem', background: 'transparent', border: '1px solid var(--surface-border)', borderRadius: '8px', cursor: 'pointer', color: 'var(--text-secondary)', font: 'inherit', fontSize: '0.85rem' }}
          >
            <RefreshCw size={15} /> Refresh
          </button>
          {!isViewOnly && viewMode === 'invoice' && (
            <button
              onClick={() => {
                const items = selectedIds.size > 0
                  ? filteredInvoices.filter(inv => selectedIds.has(inv.id))
                  : filteredInvoices.filter(inv => inv.buyerContact);
                if (!items.length) { alert('No invoices with contact numbers in current filter.'); return; }
                startBulk(items);
              }}
              style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', padding: '0.55rem 1.1rem', background: '#25D366', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 700, font: 'inherit', fontSize: '0.85rem' }}
            >
              <Send size={15} />
              {selectedIds.size > 0 ? `Remind Selected (${selectedIds.size})` : 'Bulk Remind'}
            </button>
          )}
        </div>
      </div>

      {/* KPI strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
        {([
          { label: 'Total Outstanding',    value: `₹${fmtINR(totalOutstanding)}`, color: '#6366f1', icon: <Bell size={17} /> },
          { label: 'Retailers Pending',    value: retailerCount,                  color: '#f59e0b', icon: <Users size={17} /> },
          { label: 'Reminders Sent',       value: remLoadng ? '…' : totalReminders, color: '#3b82f6', icon: <MessageSquare size={17} /> },
          { label: '90+ Days Outstanding', value: bucket90amount > 0 ? `₹${fmtINR(bucket90amount)}` : '—', color: '#ef4444', icon: <AlertTriangle size={17} /> },
        ] as { label: string; value: string | number; color: string; icon: React.ReactNode }[]).map(s => (
          <div key={s.label} style={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderLeft: `4px solid ${s.color}`, borderRadius: '12px', padding: '1.1rem 1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: s.color, marginBottom: '0.35rem', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {s.icon} {s.label}
            </div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800 }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* View toggle + aging filters */}
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
        {/* View mode toggle */}
        <div style={{ display: 'flex', border: '1px solid var(--surface-border)', borderRadius: '8px', overflow: 'hidden', flexShrink: 0 }}>
          {(['invoice', 'retailer'] as ViewMode[]).map(mode => (
            <button key={mode} onClick={() => { setViewMode(mode); setSelectedIds(new Set()); }}
              style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.45rem 0.9rem', border: 'none', background: viewMode === mode ? 'var(--primary-light)' : 'transparent', color: viewMode === mode ? '#fff' : 'var(--text-secondary)', fontWeight: viewMode === mode ? 700 : 400, cursor: 'pointer', font: 'inherit', fontSize: '0.8rem' }}
            >
              {mode === 'invoice' ? <List size={13} /> : <Users size={13} />}
              {mode === 'invoice' ? 'Invoice-wise' : 'Retailer-wise'}
            </button>
          ))}
        </div>

        <span style={{ color: 'var(--surface-border)', fontSize: '1.2rem' }}>|</span>

        {/* Aging bucket filters */}
        {AGING_BUCKETS.map(f => (
          <button key={f} onClick={() => setAgingFilter(f)}
            style={{ padding: '0.35rem 0.75rem', borderRadius: '20px', border: `1px solid ${agingFilter === f ? 'var(--primary-light)' : 'var(--surface-border)'}`, background: agingFilter === f ? 'var(--primary-light)' : 'transparent', color: agingFilter === f ? '#fff' : f === '90+' && agingCounts['90+']?.count > 0 ? '#ef4444' : 'var(--text-secondary)', fontWeight: agingFilter === f ? 600 : 400, cursor: 'pointer', font: 'inherit', fontSize: '0.78rem', whiteSpace: 'nowrap' }}
          >
            {AGING_LABELS[f]}
            <span style={{ marginLeft: '0.3rem', opacity: 0.75 }}>({agingCounts[f]?.count ?? 0})</span>
          </button>
        ))}

        <span style={{ marginLeft: 'auto', color: 'var(--text-tertiary)', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
          {displayCount} record{displayCount !== 1 ? 's' : ''}
        </span>
      </div>

      {/* Table area */}
      {isLoading ? (
        <div style={{ textAlign: 'center', padding: '4rem', color: 'var(--text-secondary)' }}>
          <Loader2 className="animate-spin" size={32} style={{ margin: '0 auto' }} />
        </div>
      ) : displayCount === 0 ? (
        <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--surface-raised)', borderRadius: '12px', border: '1px solid var(--surface-border)', color: 'var(--text-secondary)' }}>
          <CheckCircle2 size={44} style={{ color: '#10b981', margin: '0 auto 1rem', display: 'block', opacity: 0.7 }} />
          <h3 style={{ margin: '0 0 0.4rem' }}>All Clear</h3>
          <p style={{ margin: 0, fontSize: '0.88rem' }}>No invoices match the current filter.</p>
        </div>
      ) : viewMode === 'invoice' ? (
        /* ── Invoice-wise table ── */
        <div style={{ overflowX: 'auto', borderRadius: '12px', border: '1px solid var(--surface-border)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '1020px' }}>
            <thead>
              <tr>
                {!isViewOnly && <th style={{ ...TH, width: '32px' }}><input type="checkbox" onChange={e => setSelectedIds(e.target.checked ? new Set(filteredInvoices.map(i => i.id)) : new Set())} checked={selectedIds.size === filteredInvoices.length && filteredInvoices.length > 0} /></th>}
                <th style={TH}>Invoice</th>
                <th style={TH}>Retailer</th>
                <th style={TH}>Outstanding</th>
                <th style={TH}>Invoice Date</th>
                <th style={TH}>Due / Age</th>
                <th style={TH}>Last Reminded</th>
                <th style={TH}>Reminders</th>
                <th style={TH}>Status</th>
                {!isViewOnly && <th style={TH}>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {filteredInvoices.map((inv, idx) => {
                const badge   = dueBadge(inv);
                const rInfo   = orderReminderInfo(inv.id);
                const isWarn  = rInfo.daysSince !== null && rInfo.daysSince < COOLDOWN_DAYS;
                const pStatus = inv.paymentStatus || inv.status || 'Pending';
                const pColor  = pStatus.toLowerCase() === 'paid' ? '#10b981' : pStatus.toLowerCase() === 'partial' ? '#f59e0b' : '#ef4444';
                const rowBg   = idx % 2 === 0 ? 'transparent' : 'hsla(0,0%,100%,0.018)';
                const isSelected = selectedIds.has(inv.id);
                return (
                  <tr key={inv.id} style={{ background: isSelected ? 'hsla(243,75%,59%,0.07)' : rowBg }}
                    onMouseEnter={e => { if (!isSelected) e.currentTarget.style.background = 'var(--surface-raised)'; }}
                    onMouseLeave={e => { if (!isSelected) e.currentTarget.style.background = rowBg; }}
                  >
                    {!isViewOnly && (
                      <td style={TD}>
                        <input type="checkbox" checked={isSelected} onChange={e => setSelectedIds(prev => { const s = new Set(prev); e.target.checked ? s.add(inv.id) : s.delete(inv.id); return s; })} />
                      </td>
                    )}
                    <td style={TD}>
                      <span style={{ fontWeight: 700, color: 'var(--primary-light)', fontSize: '0.8rem' }}>{inv.orderNumber}</span>
                    </td>
                    <td style={TD}>
                      <span style={{ fontWeight: 600 }}>{inv.retailerName || '—'}</span>
                      {inv.buyerContact && <span style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>{inv.buyerContact}</span>}
                    </td>
                    <td style={{ ...TD, fontWeight: 700, whiteSpace: 'nowrap' }}>₹{fmtINR(inv.netAmount)}</td>
                    <td style={{ ...TD, fontSize: '0.8rem', color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>{inv.invoiceDate}</td>
                    <td style={TD}>
                      {badge ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 700, padding: '0.18rem 0.55rem', borderRadius: '8px', background: `${badge.color}18`, color: badge.color, border: `1px solid ${badge.color}44`, whiteSpace: 'nowrap' }}>
                          {badge.color === '#10b981' ? <Clock size={11} /> : <AlertTriangle size={11} />}
                          {badge.label}
                        </span>
                      ) : <span style={{ color: 'var(--text-tertiary)', fontSize: '0.78rem' }}>—</span>}
                    </td>
                    <td style={TD}>
                      {rInfo.lastDate ? (
                        <>
                          <span style={{ fontSize: '0.78rem', color: isWarn ? '#f59e0b' : 'var(--text-secondary)' }}>{fmtDate(rInfo.lastDate)}</span>
                          {isWarn && <span style={{ display: 'block', fontSize: '0.68rem', color: '#f59e0b' }}>{rInfo.daysSince}d ago</span>}
                        </>
                      ) : <span style={{ color: 'var(--text-tertiary)', fontSize: '0.78rem' }}>Never</span>}
                    </td>
                    <td style={{ ...TD, textAlign: 'center' as const }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', justifyContent: 'center' }}>
                        <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>{rInfo.count}</span>
                        {rInfo.count > 0 && (
                          <button onClick={() => { setHistoryOrderId(inv.id); setHistoryRetailerId(null); }}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary-light)', padding: '0.1rem' }}
                            title="View reminder history"
                          ><History size={13} /></button>
                        )}
                      </div>
                    </td>
                    <td style={TD}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 600, padding: '0.2rem 0.6rem', borderRadius: '8px', background: `${pColor}18`, color: pColor, border: `1px solid ${pColor}44`, whiteSpace: 'nowrap' }}>
                        {pStatus}
                      </span>
                    </td>
                    {!isViewOnly && (
                      <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                          {isWarn && <span title={`Last reminded ${rInfo.daysSince}d ago`}><Info size={13} style={{ color: '#f59e0b' }} /></span>}
                          <button onClick={() => sendReminder(inv)} disabled={!inv.buyerContact || writing.has(inv.id)}
                            style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.3rem 0.65rem', background: inv.buyerContact ? '#25D366' : 'var(--surface-border)', color: '#fff', border: 'none', borderRadius: '6px', cursor: inv.buyerContact ? 'pointer' : 'not-allowed', fontWeight: 600, font: 'inherit', fontSize: '0.76rem', opacity: writing.has(inv.id) ? 0.7 : 1 }}
                          >
                            {writing.has(inv.id) ? <Loader2 size={11} className="animate-spin" /> : <MessageSquare size={12} />}
                            Remind
                          </button>
                          <button onClick={() => markPaid(inv)}
                            style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.3rem 0.65rem', background: '#10b981', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: 600, font: 'inherit', fontSize: '0.76rem' }}
                          >
                            <CheckCircle2 size={12} /> {inv.retailerId ? 'Record payment' : 'Paid'}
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
      ) : (
        /* ── Retailer-wise table ── */
        <div style={{ overflowX: 'auto', borderRadius: '12px', border: '1px solid var(--surface-border)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '880px' }}>
            <thead>
              <tr>
                {(['Retailer', '# Invoices', 'Total Outstanding', 'Oldest Invoice', 'Last Reminded', 'Reminders', 'Days Since', 'Actions'] as const).map(h => (
                  <th key={h} style={TH}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {retailerRows.map((row, idx) => {
                const isWarn  = row.daysSinceLastReminder !== null && row.daysSinceLastReminder < COOLDOWN_DAYS;
                const rKey    = `r_${row.retailerId}`;
                const rowBg   = idx % 2 === 0 ? 'transparent' : 'hsla(0,0%,100%,0.018)';
                return (
                  <tr key={row.retailerId} style={{ background: rowBg }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'var(--surface-raised)')}
                    onMouseLeave={e => (e.currentTarget.style.background = rowBg)}
                  >
                    <td style={TD}>
                      <span style={{ fontWeight: 600 }}>{row.retailerName}</span>
                      {row.buyerContact && <span style={{ display: 'block', fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>{row.buyerContact}</span>}
                    </td>
                    <td style={{ ...TD, textAlign: 'center' as const, fontWeight: 700 }}>{row.invoices.length}</td>
                    <td style={{ ...TD, fontWeight: 700, whiteSpace: 'nowrap' }}>₹{fmtINR(row.totalOutstanding)}</td>
                    <td style={{ ...TD, fontSize: '0.8rem', color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>{row.oldestInvoiceDate}</td>
                    <td style={TD}>
                      {row.lastRemindedAt ? (
                        <>
                          <span style={{ fontSize: '0.78rem', color: isWarn ? '#f59e0b' : 'var(--text-secondary)' }}>{fmtDate(row.lastRemindedAt)}</span>
                        </>
                      ) : <span style={{ color: 'var(--text-tertiary)', fontSize: '0.78rem' }}>Never</span>}
                    </td>
                    <td style={{ ...TD, textAlign: 'center' as const }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', justifyContent: 'center' }}>
                        <span style={{ fontWeight: 700 }}>{row.reminderCount}</span>
                        {row.reminderCount > 0 && (
                          <button onClick={() => { setHistoryRetailerId(row.retailerId); setHistoryOrderId(null); }}
                            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary-light)', padding: '0.1rem' }}
                            title="View reminder history"
                          ><History size={13} /></button>
                        )}
                      </div>
                    </td>
                    <td style={{ ...TD, fontSize: '0.8rem', color: isWarn ? '#f59e0b' : 'var(--text-secondary)' }}>
                      {row.daysSinceLastReminder !== null ? `${row.daysSinceLastReminder}d` : '—'}
                    </td>
                    <td style={{ ...TD, whiteSpace: 'nowrap' }}>
                      {!isViewOnly && (
                        <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                          {isWarn && <span title={`Last reminded ${row.daysSinceLastReminder}d ago`}><Info size={13} style={{ color: '#f59e0b' }} /></span>}
                          <button onClick={() => sendRetailerReminder(row)} disabled={!row.buyerContact || writing.has(rKey)}
                            style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.3rem 0.65rem', background: row.buyerContact ? '#25D366' : 'var(--surface-border)', color: '#fff', border: 'none', borderRadius: '6px', cursor: row.buyerContact ? 'pointer' : 'not-allowed', fontWeight: 600, font: 'inherit', fontSize: '0.76rem', opacity: writing.has(rKey) ? 0.7 : 1 }}
                          >
                            {writing.has(rKey) ? <Loader2 size={11} className="animate-spin" /> : <MessageSquare size={12} />}
                            Remind All
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Footer note */}
      <div style={{ marginTop: '1.25rem', padding: '0.85rem 1rem', background: 'hsla(134,61%,41%,0.07)', borderRadius: '8px', border: '1px solid hsla(134,61%,41%,0.18)', fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
        <MessageSquare size={16} style={{ color: '#25D366', flexShrink: 0 }} />
        <span>
          Reminders open WhatsApp with a pre-filled message. Status is <strong>Opened</strong> when the tab opens, or <strong>Initiated</strong> if the browser blocked the popup.
          Aging uses <strong>due date</strong> when available, otherwise <strong>invoice date</strong>.
          A <span style={{ color: '#f59e0b' }}>⚠ cooldown warning</span> appears when reminded within {COOLDOWN_DAYS} days.
        </span>
      </div>

      {/* ── Bulk Queue Modal ── */}
      {bulkActive && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--surface-border)', borderRadius: '16px', width: '100%', maxWidth: '540px', maxHeight: '90vh', overflow: 'auto', padding: '1.75rem' }}>
            {/* Modal header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700 }}>Bulk WhatsApp Reminders</h2>
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  {bulkAllDone
                    ? `Done — ${bulkDone} sent, ${bulkSkipped} skipped`
                    : `${bulkStep + 1} of ${bulkQueue.length} · ${bulkDone} sent · ${bulkSkipped} skipped`
                  }
                </p>
              </div>
              <button onClick={closeBulk} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', padding: '0.25rem' }}>
                <X size={20} />
              </button>
            </div>

            {/* Progress bar */}
            <div style={{ height: '6px', background: 'var(--surface-border)', borderRadius: '3px', marginBottom: '1.5rem', overflow: 'hidden' }}>
              <div style={{ height: '100%', background: '#25D366', borderRadius: '3px', width: `${((bulkDone + bulkSkipped) / bulkQueue.length) * 100}%`, transition: 'width 0.3s' }} />
            </div>

            {bulkAllDone ? (
              /* Summary */
              <div style={{ textAlign: 'center', padding: '1rem 0' }}>
                <CheckCircle2 size={40} style={{ color: '#10b981', margin: '0 auto 0.75rem', display: 'block' }} />
                <p style={{ margin: '0 0 1.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                  {bulkDone} reminder{bulkDone !== 1 ? 's' : ''} sent, {bulkSkipped} skipped.
                </p>
                <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', flexWrap: 'wrap' }}>
                  {bulkQueue.map((item, i) => (
                    <span key={i} style={{ fontSize: '0.74rem', padding: '0.2rem 0.6rem', borderRadius: '8px', background: item.status === 'done' ? '#10b98120' : '#94a3b820', color: item.status === 'done' ? '#10b981' : 'var(--text-tertiary)', border: `1px solid ${item.status === 'done' ? '#10b98140' : 'var(--surface-border)'}` }}>
                      {item.inv.orderNumber} · {item.status}
                    </span>
                  ))}
                </div>
                <button onClick={closeBulk} style={{ marginTop: '1.5rem', padding: '0.6rem 1.5rem', background: 'var(--primary-light)', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 600, font: 'inherit' }}>
                  Close
                </button>
              </div>
            ) : currentBulkItem ? (
              /* Current item */
              <div>
                {/* Queue scroll */}
                <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '1.25rem', overflowX: 'auto', paddingBottom: '0.25rem' }}>
                  {bulkQueue.map((item, i) => (
                    <div key={i} style={{ flexShrink: 0, width: '28px', height: '28px', borderRadius: '50%', border: `2px solid ${i === bulkStep ? '#25D366' : item.status === 'done' ? '#10b981' : item.status === 'skipped' ? '#94a3b8' : 'var(--surface-border)'}`, background: i === bulkStep ? '#25D36620' : item.status === 'done' ? '#10b98120' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.65rem', fontWeight: 700, color: i === bulkStep ? '#25D366' : item.status === 'done' ? '#10b981' : 'var(--text-tertiary)' }}>
                      {item.status === 'done' ? '✓' : item.status === 'skipped' ? '–' : i + 1}
                    </div>
                  ))}
                </div>

                {/* Invoice card */}
                <div style={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderRadius: '12px', padding: '1.1rem', marginBottom: '1.25rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.5rem' }}>
                    <span style={{ fontWeight: 700, color: 'var(--primary-light)', fontSize: '0.88rem' }}>{currentBulkItem.inv.orderNumber}</span>
                    <span style={{ fontWeight: 800, fontSize: '1rem' }}>₹{fmtINR(currentBulkItem.inv.netAmount)}</span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: '0.95rem', marginBottom: '0.25rem' }}>{currentBulkItem.inv.retailerName}</div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-tertiary)' }}>
                    Invoice: {currentBulkItem.inv.invoiceDate}
                    {currentBulkItem.inv.buyerContact && <> · {currentBulkItem.inv.buyerContact}</>}
                  </div>
                  {!currentBulkItem.inv.buyerContact && (
                    <div style={{ marginTop: '0.5rem', fontSize: '0.78rem', color: '#ef4444', fontWeight: 600 }}>⚠ No contact number — will be skipped</div>
                  )}
                </div>

                {/* Action buttons */}
                <div style={{ display: 'flex', gap: '0.75rem' }}>
                  <button onClick={bulkOpenWA} disabled={!currentBulkItem.inv.buyerContact}
                    style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem', padding: '0.65rem', background: currentBulkItem.inv.buyerContact ? '#25D366' : 'var(--surface-border)', color: '#fff', border: 'none', borderRadius: '8px', cursor: currentBulkItem.inv.buyerContact ? 'pointer' : 'not-allowed', fontWeight: 700, font: 'inherit', fontSize: '0.88rem' }}
                  >
                    <MessageSquare size={15} /> Open WhatsApp & Continue
                  </button>
                  <button onClick={bulkSkip}
                    style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.65rem 1rem', background: 'transparent', border: '1px solid var(--surface-border)', borderRadius: '8px', cursor: 'pointer', color: 'var(--text-secondary)', font: 'inherit', fontSize: '0.88rem' }}
                  >
                    <SkipForward size={15} /> Skip
                  </button>
                </div>

                {currentBulkItem.status !== 'pending' && bulkStep < bulkQueue.length - 1 && (
                  <button onClick={() => setBulkStep(s => s + 1)}
                    style={{ width: '100%', marginTop: '0.6rem', padding: '0.5rem', background: 'transparent', border: '1px solid var(--surface-border)', borderRadius: '8px', cursor: 'pointer', color: 'var(--text-secondary)', font: 'inherit', fontSize: '0.82rem' }}
                  >
                    Next →
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* ── History Panel ── */}
      {(historyOrderId || historyRetailerId) && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 999 }} onClick={() => { setHistoryOrderId(null); setHistoryRetailerId(null); }}>
          <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: '100%', maxWidth: '420px', background: 'var(--surface)', borderLeft: '1px solid var(--surface-border)', padding: '1.5rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Reminder History</h3>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{historyTitle}</p>
              </div>
              <button onClick={() => { setHistoryOrderId(null); setHistoryRetailerId(null); }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}
              ><X size={18} /></button>
            </div>

            {historyItems.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)', fontSize: '0.88rem' }}>No reminders recorded yet.</div>
            ) : historyItems.map((r, i) => {
              const d = r.createdAt?.toDate?.();
              return (
                <div key={r.id} style={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderRadius: '10px', padding: '0.9rem 1rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.4rem' }}>
                    <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--primary-light)' }}>{r.orderNumber}</span>
                    <span style={{ fontSize: '0.72rem', padding: '0.15rem 0.5rem', borderRadius: '6px', background: r.status === 'opened' ? '#10b98118' : '#f59e0b18', color: r.status === 'opened' ? '#10b981' : '#f59e0b', border: `1px solid ${r.status === 'opened' ? '#10b98140' : '#f59e0b40'}` }}>
                      {r.status === 'opened' ? 'WhatsApp Opened' : 'Initiated'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.25rem' }}>{r.retailerName}</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: 'var(--text-tertiary)' }}>
                    <span>₹{fmtINR(r.outstandingAmount)} outstanding at time</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <MessageSquare size={11} style={{ color: '#25D366' }} /> {r.channel}
                    </span>
                  </div>
                  <div style={{ marginTop: '0.4rem', fontSize: '0.74rem', color: 'var(--text-tertiary)', display: 'flex', justifyContent: 'space-between' }}>
                    <span>By: {r.initiatedBy}</span>
                    <span>{d ? d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
