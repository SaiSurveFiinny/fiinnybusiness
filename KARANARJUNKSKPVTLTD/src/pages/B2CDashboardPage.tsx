import { useState, useMemo } from 'react';
import { ShoppingCart, TrendingUp, ShieldAlert, ReceiptText, IndianRupee, Calendar, CreditCard, Clock, BarChart3 } from 'lucide-react';
import { useAnalyticsCollection } from '../hooks/useAnalyticsCollection';
import { erpDateKey, shiftCalendarDay } from '../utils/dateRanges';
import { resolveSalesBill, type SalesBillRow } from '../utils/salesReport';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import {
    ResponsiveContainer, ComposedChart, Bar, Line,
    XAxis, YAxis, CartesianGrid, Tooltip, Legend
} from 'recharts';

const fmtINR = (n: number) => {
    if (n >= 1_00_00_000) return `₹${(n / 1_00_00_000).toFixed(1).replace(/\.0$/, '')}Cr`;
    if (n >= 1_00_000)    return `₹${(n / 1_00_000).toFixed(2).replace(/\.?0+$/, '')}L`;
    if (n >= 1_000)       return `₹${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return `₹${Math.round(n).toLocaleString('en-IN')}`;
};

interface DailyBucket { date: string; revenue: number; orders: number; }

export default function B2CDashboardPage() {
    const { userRole, tenantId } = useAuth();
    const { docs, loading, error } = useAnalyticsCollection(tenantId, 'salesOrders');
    const [chartMode, setChartMode] = useState<'30d' | '7d'>('30d');
    const todayKey = erpDateKey();
    const { orders, stats, chartData } = useMemo(() => {
        const monthStart = todayKey.slice(0, 7) + '-01';
        const stats = {
            todayRevenue: 0, todayCount: 0, monthRevenue: 0, monthCount: 0,
            cashRevenue: 0, creditRevenue: 0, pendingCount: 0, pendingDues: 0,
        };
        const daily = new Map<string, DailyBucket>();
        const bills: SalesBillRow[] = [];
        for (const doc of docs) {
            const data = doc.data();
            const bill = resolveSalesBill(doc.id, data);
            if (!bill || bill.channel !== 'sale_pos' || bill.date > todayKey) continue;
            bills.push(bill);
            if (bill.date === todayKey) {
                stats.todayRevenue += bill.billAmount;
                stats.todayCount++;
            }
            if (bill.date >= monthStart) {
                stats.monthRevenue += bill.billAmount;
                stats.monthCount++;
                const mode = String(data.paymentMethod ?? data.modeOfPayment ?? '').trim().toLowerCase();
                if (mode === 'cash') stats.cashRevenue += bill.billAmount;
                else stats.creditRevenue += bill.billAmount;
            }
            if (bill.outstanding > 0) {
                stats.pendingCount++;
                stats.pendingDues += bill.outstanding;
            }
            const bucket = daily.get(bill.date) ?? { date: bill.date, revenue: 0, orders: 0 };
            bucket.revenue += bill.billAmount;
            bucket.orders++;
            daily.set(bill.date, bucket);
        }
        return {
            orders: bills.sort((a, b) => b.date.localeCompare(a.date) || b.billNumber.localeCompare(a.billNumber, undefined, { numeric: true })).slice(0, 15),
            stats: { ...stats, avgOrderValue: stats.monthCount ? stats.monthRevenue / stats.monthCount : 0 },
            chartData: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
        };
    }, [docs, todayKey]);

    if (userRole !== 'admin' && userRole !== 'analyst') {
        return (
            <div style={{ textAlign: 'center', padding: '4rem', color: 'var(--danger)' }}>
                <ShieldAlert size={48} style={{ margin: '0 auto 1rem auto' }} />
                <h2>Access Denied</h2>
                <p>Only authorized personnel can view the dashboard.</p>
                <div style={{ marginTop: '2rem' }}>
                    <Link to="/pos" className="btn btn-primary animate-pulse" style={{ textDecoration: 'none' }}>Go to POS Billing</Link>
                </div>
            </div>
        );
    }

    const chartStart = shiftCalendarDay(todayKey, chartMode === '7d' ? -6 : -29);
    const visibleChart = chartData.filter(day => day.date >= chartStart);

    const KpiCard = ({ label, value, sub, icon: Icon, color, border }: { label: string; value: string; sub?: string; icon: any; color: string; border: string }) => (
        <div className="glass-panel" style={{ padding: '1.25rem 1.5rem', borderLeft: `4px solid ${border}`, background: `linear-gradient(120deg, ${color}, transparent)`, overflow: 'hidden' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                    <p style={{ color: 'var(--text-secondary)', fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.3rem' }}>{label}</p>
                    <h2 style={{ margin: 0, fontSize: 'clamp(1rem, 2.2vw, 1.45rem)', fontWeight: 800, color: border, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{loading ? '—' : value}</h2>
                    {sub && <p style={{ margin: '0.2rem 0 0', color: 'var(--text-tertiary)', fontSize: '0.72rem' }}>{loading ? '' : sub}</p>}
                </div>
                <div style={{ background: `${border}22`, borderRadius: '12px', padding: '0.65rem', flexShrink: 0 }}>
                    <Icon size={20} color={border} />
                </div>
            </div>
        </div>
    );

    return (
        <div className="animate-fade-in" style={{ maxWidth: '1100px', margin: '0 auto' }}>

            {/* Header */}
            <div style={{ marginBottom: '2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                    <h1 className="primary-gradient-text" style={{ fontSize: '2rem' }}>B2C Dashboard</h1>
                    <p style={{ color: 'var(--text-secondary)' }}>Gross counter sales before returns · unpaid balances after returns.</p>
                </div>
                <Link to="/pos" className="btn btn-primary animate-pulse" style={{ textDecoration: 'none' }}>
                    <ShoppingCart size={20} /> New POS Bill
                </Link>
            </div>

            {/* KPI Grid — 6 cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '2rem' }}>
                <KpiCard label="Today's Revenue" value={fmtINR(stats.todayRevenue)} sub={`${stats.todayCount} bills today`} icon={IndianRupee} color="rgba(16,185,129,0.07)" border="#10b981" />
                <KpiCard label="This Month" value={fmtINR(stats.monthRevenue)} sub={`${stats.monthCount} bills this month`} icon={Calendar} color="rgba(99,102,241,0.07)" border="#818cf8" />
                <KpiCard label="Avg Order Value" value={fmtINR(stats.avgOrderValue)} sub={`across ${stats.monthCount} bills this month`} icon={TrendingUp} color="rgba(245,158,11,0.07)" border="#f59e0b" />
                <KpiCard label="Cash Sales" value={fmtINR(stats.cashRevenue)} sub="this month · Cash" icon={IndianRupee} color="rgba(16,185,129,0.05)" border="#34d399" />
                <KpiCard label="Other Sales" value={fmtINR(stats.creditRevenue)} sub="non-cash or unspecified" icon={CreditCard} color="rgba(96,165,250,0.07)" border="#60a5fa" />
                <KpiCard label="Pending / Unpaid" value={fmtINR(stats.pendingDues)} sub={`${stats.pendingCount} open invoices`} icon={Clock} color="rgba(239,68,68,0.07)" border="#f87171" />
            </div>

            {/* Chart */}
            <div className="glass-panel" style={{ padding: '1.5rem', marginBottom: '2rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                        <BarChart3 size={22} color="var(--primary-light)" />
                        <h3 style={{ margin: 0, fontSize: '1.1rem' }}>POS Revenue & Order Volume</h3>
                    </div>
                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                        {(['7d', '30d'] as const).map(m => (
                            <button key={m} onClick={() => setChartMode(m)}
                                style={{ padding: '0.3rem 0.85rem', borderRadius: '20px', border: `1px solid ${chartMode === m ? 'var(--primary-light)' : 'var(--surface-border)'}`, background: chartMode === m ? 'var(--primary-light)' : 'transparent', color: chartMode === m ? '#fff' : 'var(--text-secondary)', fontWeight: 600, fontSize: '0.8rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                                {m === '7d' ? 'Last 7 days' : 'Last 30 days'}
                            </button>
                        ))}
                    </div>
                </div>
                <div style={{ height: '340px' }}>
                    <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={visibleChart} margin={{ top: 5, right: 20, left: 0, bottom: 0 }}>
                            <defs>
                                <linearGradient id="revGradient" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                                    <stop offset="95%" stopColor="#10b981" stopOpacity={0.03} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--surface-border)" vertical={false} />
                            <XAxis dataKey="date" stroke="var(--text-tertiary)" fontSize={11} tickLine={false} axisLine={false}
                                tickFormatter={s => { const d = new Date(s + 'T00:00:00'); return `${d.getDate()} ${d.toLocaleString('default', { month: 'short' })}`; }} />
                            <YAxis yAxisId="rev" stroke="var(--text-tertiary)" fontSize={11} tickLine={false} axisLine={false}
                                tickFormatter={v => fmtINR(v)} />
                            <YAxis yAxisId="cnt" orientation="right" stroke="var(--text-tertiary)" fontSize={11} tickLine={false} axisLine={false}
                                tickFormatter={v => `${v} bills`} />
                            <Tooltip
                                contentStyle={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderRadius: '10px', color: 'var(--text-primary)' }}
                                formatter={(value: any, name?: string) => name === 'revenue' ? [fmtINR(Number(value)), 'Revenue'] : [value, 'Bills']}
                                labelFormatter={s => { const d = new Date(s + 'T00:00:00'); return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }); }}
                            />
                            <Legend iconType="circle" wrapperStyle={{ fontSize: '0.82rem', paddingTop: '0.5rem' }} />
                            <Bar yAxisId="rev" dataKey="revenue" name="Revenue" fill="url(#revGradient)" stroke="#10b981" strokeWidth={1.5} radius={[4, 4, 0, 0]} />
                            <Line yAxisId="cnt" dataKey="orders" name="Bills" type="monotone" stroke="#818cf8" strokeWidth={2.5} dot={{ r: 3, fill: '#818cf8' }} activeDot={{ r: 5 }} />
                        </ComposedChart>
                    </ResponsiveContainer>
                </div>
            </div>

            {/* Cash vs Credit Visual Split */}
            {!loading && stats.monthRevenue > 0 && (
                <div className="glass-panel" style={{ padding: '1.25rem 1.5rem', marginBottom: '2rem' }}>
                    <p style={{ margin: '0 0 0.6rem', fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-secondary)' }}>Payment Mode Split · This Month</p>
                    <div style={{ display: 'flex', borderRadius: '8px', overflow: 'hidden', height: '28px', gap: '2px' }}>
                        <div style={{ flex: stats.cashRevenue, background: '#10b981', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: '0.75rem', fontWeight: 700, minWidth: '2px' }}>
                            {stats.monthRevenue > 0 && Math.round(stats.cashRevenue * 100 / stats.monthRevenue) > 8 ? `Cash ${Math.round(stats.cashRevenue * 100 / stats.monthRevenue)}%` : ''}
                        </div>
                        <div style={{ flex: stats.creditRevenue, background: '#818cf8', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: '0.75rem', fontWeight: 700, minWidth: '2px' }}>
                            {stats.monthRevenue > 0 && Math.round(stats.creditRevenue * 100 / stats.monthRevenue) > 8 ? `Other ${Math.round(stats.creditRevenue * 100 / stats.monthRevenue)}%` : ''}
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: '1.5rem', marginTop: '0.5rem', fontSize: '0.78rem', color: 'var(--text-tertiary)' }}>
                        <span>🟢 Cash: {fmtINR(stats.cashRevenue)}</span>
                        <span>🟣 Other: {fmtINR(stats.creditRevenue)}</span>
                    </div>
                </div>
            )}

            {/* Recent POS Orders */}
            <h3 style={{ marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <ReceiptText size={20} color="var(--primary-light)" /> Recent POS Orders
            </h3>
            {loading ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-tertiary)' }}>Loading...</div>
            ) : orders.length === 0 ? (
                <div className="glass-panel" style={{ textAlign: 'center', padding: '4rem 2rem' }}>
                    <ShoppingCart size={48} color="var(--surface-border)" style={{ marginBottom: '1rem' }} />
                    <h3 style={{ color: 'var(--text-secondary)' }}>No POS Orders</h3>
                    <p style={{ color: 'var(--text-tertiary)', marginBottom: '1.5rem' }}>No walk-in transactions yet.</p>
                    <Link to="/pos" className="btn btn-secondary animate-pulse" style={{ textDecoration: 'none' }}>Create First Bill</Link>
                </div>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1rem' }}>
                    {orders.map((o) => {
                        const amt = o.billAmount;
                        const isPaid = o.outstanding === 0;
                        const dateLabel = new Date(o.date + 'T00:00:00').toLocaleDateString('en-IN');
                        return (
                            <div key={o.orderId} className="glass-panel" style={{ padding: '1rem 1.25rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.6rem' }}>
                                    <div style={{ minWidth: 0 }}>
                                        <h4 style={{ margin: 0, fontSize: '1rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '160px' }}>{o.customerName || 'Walk-in'}</h4>
                                        <p style={{ color: 'var(--text-tertiary)', fontSize: '0.78rem', margin: '2px 0 0' }}>{o.billNumber}</p>
                                    </div>
                                    <span style={{ fontWeight: 800, fontSize: '1rem', color: 'var(--primary-light)', whiteSpace: 'nowrap', marginLeft: '0.5rem' }}>{fmtINR(amt)}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '0.6rem', borderTop: '1px solid var(--surface-border)', fontSize: '0.78rem' }}>
                                    <span style={{ color: 'var(--text-secondary)' }}>{dateLabel}</span>
                                    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                                        <span style={{ padding: '2px 8px', borderRadius: '99px', fontSize: '0.72rem', fontWeight: 600, background: isPaid ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.12)', color: isPaid ? '#10b981' : '#f59e0b' }}>
                                            {isPaid ? 'Paid' : o.amountPaid > 0 ? 'Partial' : 'Pending'}
                                        </span>
                                        <span style={{ padding: '2px 8px', borderRadius: '99px', fontSize: '0.72rem', fontWeight: 600, background: 'rgba(99,102,241,0.1)', color: '#818cf8' }}>
                                            {o.paymentMode || 'N/A'}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            <div style={{ textAlign: 'center', marginTop: '1.5rem' }}>
                <Link to="/pos#order-history" style={{ color: 'var(--primary-light)', textDecoration: 'none', fontWeight: 600, fontSize: '0.9rem' }}>
                    View All Orders in History →
                </Link>
            </div>
        </div>
    );
}
