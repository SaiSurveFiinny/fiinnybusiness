import { useState, useEffect, useRef, useCallback } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { db } from '../firebase';

// ─── Types ────────────────────────────────────────────────────────────────────

type ShopStatus = 'active' | 'pending_review' | 'suspended' | 'rejected';

interface KdSettings {
  kdLinkedPhone?: string;
  kdShopName?: string;
  kdShopStatus?: ShopStatus;
  kdShopType?: string;
  kdLinkedAt?: unknown;
  erpApiKey?: string;
}

interface OrderItem {
  name: string;
  qty: number;
  variantUnit: string | null;
  price: number;
  lineTotal: number;
}

interface KdOrder {
  id: string;
  status: string;
  createdAt: string | null;
  customerName: string;
  customerPhone: string;
  items: OrderItem[];
  subtotal: number;
  deliveryCharge: number;
  totalGstAdded: number;
  grandTotal: number;
  payment: {
    status: string;
    paidAt: string | null;
    mode: string | null;
    refundedAmount: number | null;
  } | null;
  invoiceNumber: string | null;
  tracking: { url: string; stage: string | null } | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatINR(n: number): string {
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
  });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

const STATUS_LABEL: Record<string, string> = {
  placed: 'Placed',
  accepted: 'Accepted',
  dispatched: 'Dispatched',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  reassigning: 'Reassigning',
};

const STATUS_COLORS: Record<string, { bg: string; color: string }> = {
  placed:           { bg: '#eff6ff', color: '#1d4ed8' },
  accepted:         { bg: '#ecfdf5', color: '#059669' },
  dispatched:       { bg: '#f0fdf4', color: '#16a34a' },
  out_for_delivery: { bg: '#fef3c7', color: '#d97706' },
  delivered:        { bg: '#dcfce7', color: '#15803d' },
  rejected:         { bg: '#fee2e2', color: '#dc2626' },
  cancelled:        { bg: '#f3f4f6', color: '#6b7280' },
  reassigning:      { bg: '#fefce8', color: '#ca8a04' },
};

function statusBadge(status: string): React.ReactNode {
  const style = STATUS_COLORS[status] ?? { bg: '#f3f4f6', color: '#374151' };
  return (
    <span style={{
      padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 600,
      background: style.bg, color: style.color,
    }}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

const SHOP_STATUS_STYLE: Record<string, { bg: string; color: string; label: string }> = {
  active:         { bg: '#dcfce7', color: '#14532d', label: '● Live on KrishiDukan' },
  pending_review: { bg: '#fef3c7', color: '#92400e', label: '⏳ Pending approval' },
  suspended:      { bg: '#fee2e2', color: '#991b1b', label: '⚠ Suspended' },
  rejected:       { bg: '#fef2f2', color: '#991b1b', label: '✕ Rejected' },
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function InventorySyncPanel({ tenantId, erpApiKey }: { tenantId: string; erpApiKey: string }) {
  const KD_API_BASE = import.meta.env['VITE_KD_API_BASE_URL'] ?? 'http://localhost:3001';
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [result, setResult] = useState<{ upserted: number; failed: number } | null>(null);

  interface InventoryItem { productId: string; price: number; mrp: number; quantity: number; }

  async function syncInventory(items: InventoryItem[] = []) {
    setSyncing(true);
    setResult(null);
    try {
      const res = await fetch(`${KD_API_BASE}/api/v1/inventory/erp-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ERP-API-Key': erpApiKey },
        body: JSON.stringify({ erpShopRef: tenantId, items }),
      });
      const data = await res.json() as { upserted?: number; failed?: number };
      setResult({ upserted: data.upserted ?? 0, failed: data.failed ?? 0 });
      setLastSync(new Date());
    } catch {
      setResult({ upserted: 0, failed: items.length });
    } finally {
      setSyncing(false);
    }
  }

  const syncRef = useRef(syncInventory);
  syncRef.current = syncInventory;
  useEffect(() => {
    (window as Record<string, unknown>)['__kdSyncInventory'] = (items: InventoryItem[]) => syncRef.current(items);
    return () => { delete (window as Record<string, unknown>)['__kdSyncInventory']; };
  }, []);

  return (
    <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 10, padding: '16px 20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <p style={{ fontSize: 13, color: '#15803d', fontWeight: 600, margin: 0 }}>Inventory Sync</p>
        {lastSync && (
          <span style={{ fontSize: 11, color: '#6b7280' }}>Last sync: {lastSync.toLocaleTimeString()}</span>
        )}
      </div>
      <p style={{ fontSize: 13, color: '#374151', margin: '0 0 12px' }}>
        Synced automatically after each billing. Trigger a manual sync below.
      </p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button
          disabled={syncing}
          onClick={() => void syncInventory([])}
          style={{
            padding: '7px 16px', background: syncing ? '#d1d5db' : '#16a34a',
            color: '#fff', border: 'none', borderRadius: 7, fontSize: 13,
            fontWeight: 600, cursor: syncing ? 'not-allowed' : 'pointer',
          }}
        >
          {syncing ? 'Syncing…' : 'Manual Sync'}
        </button>
        {result && (
          <span style={{ fontSize: 12, color: result.failed > 0 ? '#dc2626' : '#15803d' }}>
            {result.failed > 0
              ? `${result.upserted} updated, ${result.failed} failed`
              : `${result.upserted} items updated`}
          </span>
        )}
      </div>
    </div>
  );
}

function OrderCard({ order }: { order: KdOrder }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div style={{
      border: '1px solid var(--surface-border, #e5e7eb)', borderRadius: 10,
      overflow: 'hidden', marginBottom: 10,
    }}>
      {/* Row summary */}
      <button
        onClick={() => setExpanded(e => !e)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: 12,
          padding: '12px 16px', background: 'var(--surface-raised, #f9fafb)',
          border: 'none', cursor: 'pointer', textAlign: 'left',
        }}
      >
        <span style={{ flex: '0 0 auto', fontSize: 11, color: '#9ca3af', fontFamily: 'monospace' }}>
          #{order.id.slice(-6).toUpperCase()}
        </span>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: 'var(--text-primary, #111827)' }}>
          {order.customerName || 'Customer'}
        </span>
        <span style={{ flex: '0 0 auto' }}>{statusBadge(order.status)}</span>
        <span style={{ flex: '0 0 auto', fontSize: 13, fontWeight: 700, color: '#111827' }}>
          {formatINR(order.grandTotal)}
        </span>
        <span style={{ flex: '0 0 auto', fontSize: 11, color: '#6b7280' }}>
          {formatDate(order.createdAt)}
        </span>
        <span style={{ flex: '0 0 auto', fontSize: 13, color: '#6b7280' }}>
          {expanded ? '▲' : '▼'}
        </span>
      </button>

      {/* Expanded detail */}
      {expanded && (
        <div style={{ padding: '14px 16px', background: '#fff', borderTop: '1px solid #f3f4f6' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 20px', marginBottom: 14 }}>
            <Detail label="Order date" value={formatDateTime(order.createdAt)} />
            <Detail label="Customer" value={order.customerPhone || '—'} />
            <Detail label="Invoice" value={order.invoiceNumber ?? '—'} />
            {order.payment && (
              <Detail
                label="Payment"
                value={`${order.payment.status}${order.payment.mode ? ` · ${order.payment.mode}` : ''}${order.payment.paidAt ? ` · ${formatDate(order.payment.paidAt)}` : ''}`}
              />
            )}
            {order.tracking && (
              <div style={{ gridColumn: '1/-1' }}>
                <span style={{ fontSize: 11, color: '#6b7280', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Tracking</span>
                <div>
                  <a href={order.tracking.url} target="_blank" rel="noreferrer"
                    style={{ fontSize: 13, color: '#2563eb', wordBreak: 'break-all' }}>
                    {order.tracking.url}
                  </a>
                  {order.tracking.stage && (
                    <span style={{ marginLeft: 8, fontSize: 11, color: '#6b7280' }}>({order.tracking.stage})</span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Items table */}
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 12 }}>
            <thead>
              <tr style={{ background: '#f9fafb' }}>
                {['Item', 'Qty', 'Price', 'Total'].map(h => (
                  <th key={h} style={{ padding: '6px 8px', textAlign: h === 'Item' ? 'left' : 'right', color: '#6b7280', fontWeight: 600 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {order.items.map((item, i) => (
                <tr key={i} style={{ borderTop: '1px solid #f3f4f6' }}>
                  <td style={{ padding: '6px 8px' }}>
                    {item.name}{item.variantUnit ? ` (${item.variantUnit})` : ''}
                  </td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>{item.qty}</td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>{formatINR(item.price)}</td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>{formatINR(item.lineTotal || item.price * item.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Totals */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontSize: 12 }}>
            {order.subtotal > 0 && (
              <TotalRow label="Subtotal" value={formatINR(order.subtotal)} />
            )}
            {order.deliveryCharge > 0 && (
              <TotalRow label="Delivery" value={formatINR(order.deliveryCharge)} />
            )}
            {order.totalGstAdded > 0 && (
              <TotalRow label="GST" value={formatINR(order.totalGstAdded)} />
            )}
            <TotalRow label="Grand Total" value={formatINR(order.grandTotal)} bold />
            {order.payment?.refundedAmount != null && order.payment.refundedAmount > 0 && (
              <TotalRow label="Refunded" value={formatINR(order.payment.refundedAmount)} color="#dc2626" />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 11, color: '#6b7280', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
      <div style={{ fontSize: 13, color: 'var(--text-primary, #111827)', marginTop: 1 }}>{value}</div>
    </div>
  );
}

function TotalRow({ label, value, bold, color }: { label: string; value: string; bold?: boolean; color?: string }) {
  return (
    <div style={{ display: 'flex', gap: 24, justifyContent: 'flex-end' }}>
      <span style={{ color: '#6b7280' }}>{label}</span>
      <span style={{ minWidth: 80, textAlign: 'right', fontWeight: bold ? 700 : 400, color: color ?? 'inherit' }}>{value}</span>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function KrishiDukanPage() {
  const { currentUser, tenantId } = useAuth();

  // Persisted settings from Firestore
  const [settings, setSettings] = useState<KdSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);

  // Link flow
  const [phoneInput, setPhoneInput] = useState('');
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState('');

  // Unlink flow
  const [unlinking, setUnlinking] = useState(false);

  // Orders
  const [orders, setOrders] = useState<KdOrder[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');

  // ─── Load settings from Firestore ──────────────────────────────────────────
  useEffect(() => {
    if (!tenantId) return;
    void (async () => {
      try {
        const snap = await getDoc(doc(db, 'tenants', tenantId, 'settings', 'krishidukan'));
        setSettings(snap.exists() ? (snap.data() as KdSettings) : {});
      } catch {
        setSettings({});
      } finally {
        setSettingsLoading(false);
      }
    })();
  }, [tenantId]);

  // ─── Fetch orders ───────────────────────────────────────────────────────────
  const fetchOrders = useCallback(async (cursor: string | null = null, replace = true) => {
    if (!currentUser || !settings?.kdLinkedPhone) return;
    cursor ? setLoadingMore(true) : setOrdersLoading(true);
    setOrdersError('');
    try {
      const idToken = await currentUser.getIdToken();
      const qp = new URLSearchParams({ limit: '20' });
      if (cursor) qp.set('after', cursor);
      if (statusFilter) qp.set('status', statusFilter);
      const res = await fetch(`/api/krishidukan/orders?${qp.toString()}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) {
        const err = await res.json() as { error?: string };
        throw new Error(err.error ?? `HTTP ${res.status}`);
      }
      const data = await res.json() as { orders: KdOrder[]; hasMore: boolean; nextCursor: string | null };
      setOrders(prev => replace ? data.orders : [...prev, ...data.orders]);
      setHasMore(data.hasMore);
      setNextCursor(data.nextCursor);
    } catch (e) {
      setOrdersError(e instanceof Error ? e.message : 'Could not load orders.');
    } finally {
      setOrdersLoading(false);
      setLoadingMore(false);
    }
  }, [currentUser, settings?.kdLinkedPhone, statusFilter]);

  // Auto-fetch when linked account is confirmed
  useEffect(() => {
    if (settings?.kdLinkedPhone) {
      void fetchOrders(null, true);
    }
  }, [settings?.kdLinkedPhone, fetchOrders]);

  // Refetch when status filter changes
  useEffect(() => {
    if (settings?.kdLinkedPhone) {
      void fetchOrders(null, true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  // ─── Link account ───────────────────────────────────────────────────────────
  async function handleLink() {
    if (!currentUser || !tenantId) return;
    const digits = phoneInput.replace(/\D/g, '');
    if (digits.length !== 10) {
      setLinkError('Enter a valid 10-digit mobile number.');
      return;
    }
    setLinking(true);
    setLinkError('');
    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch('/api/krishidukan/link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ phone: digits }),
      });
      const data = await res.json() as {
        linked?: boolean; shopName?: string; shopStatus?: string; error?: string;
      };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);

      // Persist locally so the UI reflects the new link immediately.
      const newSettings: KdSettings = {
        ...settings,
        kdLinkedPhone: `+91${digits}`,
        kdShopName: data.shopName ?? undefined,
        kdShopStatus: data.shopStatus as ShopStatus ?? undefined,
      };
      setSettings(newSettings);
      setPhoneInput('');
      await setDoc(
        doc(db, 'tenants', tenantId, 'settings', 'krishidukan'),
        { kdLinkedPhone: `+91${digits}`, kdShopName: data.shopName ?? null, kdShopStatus: data.shopStatus ?? null },
        { merge: true },
      );
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : 'Could not connect. Please try again.');
    } finally {
      setLinking(false);
    }
  }

  // ─── Unlink account ─────────────────────────────────────────────────────────
  async function handleUnlink() {
    if (!currentUser || !tenantId) return;
    if (!window.confirm('Disconnect your KrishiDukan account? Order history will no longer be visible in ERP.')) return;
    setUnlinking(true);
    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch('/api/krishidukan/unlink', {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSettings(prev => ({
        ...prev,
        kdLinkedPhone: undefined, kdShopName: undefined,
        kdShopStatus: undefined, kdShopType: undefined,
      }));
      setOrders([]);
      setHasMore(false);
      setNextCursor(null);
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not disconnect. Please try again.');
    } finally {
      setUnlinking(false);
    }
  }

  // ─── Render ─────────────────────────────────────────────────────────────────
  if (!tenantId) return null;

  if (settingsLoading) {
    return (
      <div style={{ padding: 32, color: '#6b7280', fontSize: 14 }}>
        Loading KrishiDukan settings…
      </div>
    );
  }

  const isLinked = !!settings?.kdLinkedPhone;
  const shopStatusInfo = SHOP_STATUS_STYLE[settings?.kdShopStatus ?? ''];

  return (
    <div style={{ padding: '24px 28px', maxWidth: 760, fontFamily: 'inherit' }}>

      {/* ── Page header ── */}
      <div style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary, #111827)', margin: 0, marginBottom: 4 }}>
          KrishiDukan Marketplace
        </h2>
        <p style={{ fontSize: 13, color: '#6b7280', margin: 0 }}>
          Connect your KrishiDukan seller account to view online orders and sync inventory.
        </p>
      </div>

      {/* ── Connection card ── */}
      <div style={{
        border: '1px solid var(--surface-border, #e5e7eb)',
        borderRadius: 12, marginBottom: 20, overflow: 'hidden',
      }}>
        {/* Header row */}
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          padding: '14px 20px',
          background: isLinked ? '#f0fdf4' : 'var(--surface-raised, #f9fafb)',
          borderBottom: '1px solid var(--surface-border, #e5e7eb)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18 }}>🌾</span>
            <div>
              <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: 'var(--text-primary, #111827)' }}>
                {isLinked ? (settings?.kdShopName ?? 'KrishiDukan Account') : 'Not Connected'}
              </p>
              {isLinked && settings?.kdLinkedPhone && (
                <p style={{ margin: 0, fontSize: 12, color: '#6b7280' }}>{settings.kdLinkedPhone}</p>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {isLinked && shopStatusInfo && (
              <span style={{
                padding: '3px 12px', borderRadius: 20, fontSize: 11, fontWeight: 600,
                background: shopStatusInfo.bg, color: shopStatusInfo.color,
              }}>
                {shopStatusInfo.label}
              </span>
            )}
            {isLinked && (
              <button
                onClick={() => void handleUnlink()}
                disabled={unlinking}
                style={{
                  padding: '5px 14px', background: 'transparent', border: '1px solid #fca5a5',
                  borderRadius: 7, fontSize: 12, fontWeight: 600, color: '#dc2626',
                  cursor: unlinking ? 'not-allowed' : 'pointer', opacity: unlinking ? 0.5 : 1,
                }}
              >
                {unlinking ? 'Disconnecting…' : 'Disconnect'}
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        {isLinked ? (
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Show inventory sync only if erpApiKey is set */}
            {settings?.erpApiKey ? (
              <InventorySyncPanel tenantId={tenantId} erpApiKey={settings.erpApiKey} />
            ) : (
              <ApiKeySetup tenantId={tenantId} onSaved={key => setSettings(s => ({ ...s, erpApiKey: key }))} />
            )}
          </div>
        ) : (
          <div style={{ padding: '20px 20px' }}>
            <p style={{ fontSize: 13, color: '#374151', margin: '0 0 14px' }}>
              Enter the mobile number registered with your KrishiDukan seller account.
            </p>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', border: '1px solid #d1d5db', borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
                <span style={{ padding: '0 10px', fontSize: 13, color: '#6b7280', borderRight: '1px solid #e5e7eb' }}>+91</span>
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={e => { setPhoneInput(e.target.value); setLinkError(''); }}
                  onKeyDown={e => e.key === 'Enter' && void handleLink()}
                  placeholder="98765 43210"
                  maxLength={12}
                  style={{ padding: '8px 12px', border: 'none', outline: 'none', fontSize: 14, width: 160, fontFamily: 'monospace', letterSpacing: '0.05em' }}
                />
              </div>
              <button
                onClick={() => void handleLink()}
                disabled={linking || !phoneInput.replace(/\D/g, '').length}
                style={{
                  padding: '8px 20px', background: linking ? '#d1d5db' : '#16a34a',
                  color: '#fff', border: 'none', borderRadius: 8, fontSize: 13,
                  fontWeight: 600, cursor: linking ? 'not-allowed' : 'pointer',
                }}
              >
                {linking ? 'Verifying…' : 'Connect Account'}
              </button>
              <a
                href={import.meta.env['VITE_KD_SHOP_PORTAL_URL'] ?? 'http://localhost:5174'}
                target="_blank"
                rel="noreferrer"
                style={{
                  padding: '8px 16px', background: 'transparent', border: '1px solid #d1d5db',
                  borderRadius: 8, fontSize: 13, fontWeight: 600, color: '#374151',
                  textDecoration: 'none', display: 'inline-block',
                }}
              >
                Register on KrishiDukan →
              </a>
            </div>
            {linkError && (
              <p style={{ marginTop: 8, fontSize: 12, color: '#dc2626' }}>{linkError}</p>
            )}
          </div>
        )}
      </div>

      {/* ── Shop status warnings ── */}
      {isLinked && settings?.kdShopStatus === 'suspended' && (
        <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '12px 16px', marginBottom: 16, fontSize: 13, color: '#991b1b' }}>
          Your KrishiDukan shop is currently suspended. Contact KrishiDukan support to reinstate it.
        </div>
      )}
      {isLinked && settings?.kdShopStatus === 'pending_review' && (
        <div style={{ background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 8, padding: '12px 16px', marginBottom: 16, fontSize: 13, color: '#92400e' }}>
          Your shop is pending approval. Orders placed before approval will appear here once your shop goes live.
        </div>
      )}
      {isLinked && settings?.kdShopStatus === 'rejected' && (
        <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '12px 16px', marginBottom: 16, fontSize: 13, color: '#991b1b' }}>
          Your shop registration was rejected. Contact KrishiDukan support to reapply.
        </div>
      )}

      {/* ── Orders section ── */}
      {isLinked && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary, #111827)', margin: 0 }}>
              Online Orders
            </h3>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <select
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                style={{
                  padding: '5px 10px', border: '1px solid #d1d5db', borderRadius: 7,
                  fontSize: 12, color: '#374151', background: '#fff',
                }}
              >
                <option value="">All statuses</option>
                {Object.entries(STATUS_LABEL).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
              <button
                onClick={() => void fetchOrders(null, true)}
                disabled={ordersLoading}
                style={{
                  padding: '5px 12px', border: '1px solid #d1d5db', borderRadius: 7,
                  fontSize: 12, fontWeight: 600, background: '#fff', cursor: 'pointer',
                  color: '#374151',
                }}
              >
                {ordersLoading ? '…' : '↻ Refresh'}
              </button>
            </div>
          </div>

          {/* Loading */}
          {ordersLoading && (
            <div style={{ padding: '32px 0', textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>
              Loading orders…
            </div>
          )}

          {/* Error */}
          {!ordersLoading && ordersError && (
            <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '14px 18px', fontSize: 13, color: '#dc2626' }}>
              {ordersError}
              <button
                onClick={() => void fetchOrders(null, true)}
                style={{ marginLeft: 12, fontSize: 12, color: '#dc2626', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer' }}
              >
                Retry
              </button>
            </div>
          )}

          {/* Empty */}
          {!ordersLoading && !ordersError && orders.length === 0 && (
            <div style={{
              padding: '36px 24px', textAlign: 'center',
              border: '1px dashed #e5e7eb', borderRadius: 10, color: '#9ca3af',
            }}>
              <div style={{ fontSize: 32, marginBottom: 8 }}>📦</div>
              <p style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>No orders yet</p>
              <p style={{ margin: '4px 0 0', fontSize: 12 }}>
                {statusFilter ? `No ${STATUS_LABEL[statusFilter] ?? statusFilter} orders found.` : 'Orders placed on KrishiDukan will appear here.'}
              </p>
            </div>
          )}

          {/* Order list */}
          {!ordersLoading && orders.length > 0 && (
            <>
              {orders.map(order => <OrderCard key={order.id} order={order} />)}
              {hasMore && (
                <button
                  onClick={() => void fetchOrders(nextCursor, false)}
                  disabled={loadingMore}
                  style={{
                    width: '100%', padding: '10px', marginTop: 4,
                    background: 'var(--surface-raised, #f9fafb)',
                    border: '1px solid var(--surface-border, #e5e7eb)',
                    borderRadius: 8, fontSize: 13, fontWeight: 600, color: '#374151',
                    cursor: loadingMore ? 'not-allowed' : 'pointer',
                  }}
                >
                  {loadingMore ? 'Loading more…' : 'Load more orders'}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* ── Info strip ── */}
      <div style={{
        marginTop: 24, padding: '12px 16px',
        background: 'var(--surface-raised, #f9fafb)',
        border: '1px solid var(--surface-border, #e5e7eb)', borderRadius: 8,
      }}>
        <p style={{ fontSize: 12, color: '#6b7280', margin: 0 }}>
          <strong>How it works:</strong> After each POS billing, your product inventory is automatically pushed to KrishiDukan so nearby farmers can find what's in stock at your shop in real time. Online orders placed through KrishiDukan appear above.
        </p>
      </div>
    </div>
  );
}

// ─── ApiKeySetup (preserved for inventory sync) ───────────────────────────────

function ApiKeySetup({ tenantId, onSaved }: { tenantId: string; onSaved: (key: string) => void }) {
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!key.trim()) return;
    setSaving(true);
    try {
      await setDoc(
        doc(db, 'tenants', tenantId, 'settings', 'krishidukan'),
        { erpApiKey: key.trim() },
        { merge: true },
      );
      onSaved(key.trim());
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 8, padding: '14px 18px' }}>
      <p style={{ fontSize: 13, fontWeight: 600, color: '#92400e', margin: '0 0 6px' }}>
        Inventory Sync API Key Required
      </p>
      <p style={{ fontSize: 12, color: '#78350f', margin: '0 0 12px' }}>
        Enter the ERP API key from your KrishiDukan shop approval email to enable inventory sync.
      </p>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          type="password"
          value={key}
          onChange={e => setKey(e.target.value)}
          placeholder="Paste your ERP API key"
          style={{ flex: 1, padding: '7px 12px', border: '1px solid #fde68a', borderRadius: 7, fontSize: 13, fontFamily: 'monospace' }}
        />
        <button
          disabled={saving || !key.trim()}
          onClick={() => void save()}
          style={{ padding: '7px 16px', background: '#d97706', color: '#fff', border: 'none', borderRadius: 7, fontSize: 13, fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer' }}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
