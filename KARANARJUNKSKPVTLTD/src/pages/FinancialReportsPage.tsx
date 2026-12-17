import { useState, useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useAnalyticsCollection } from '../hooks/useAnalyticsCollection';
import { useBusinessPosition } from '../hooks/useBusinessPosition';
import { erpDateKey, erpRecordDate, erpWeekStart, shiftCalendarDay } from '../utils/dateRanges';
import { resolveSalesBill } from '../utils/salesReport';
import { netSalesFigures } from '../utils/billFigures';
import { fmtINR } from '../utils/gstCalculator';
import {
    TrendingUp, TrendingDown, Download, Loader2, Calendar, BarChart3,
    BookOpen, FileText, ArrowUpCircle, ArrowDownCircle,
} from 'lucide-react';

// ── Period helpers (string-based, matches invoiceDate / date fields) ──────────

type Period = 'today' | 'yesterday' | 'this_week' | 'this_month' | 'this_fy' | 'custom';

const PERIOD_LABELS: { key: Period; label: string }[] = [
    { key: 'today',      label: 'Today' },
    { key: 'yesterday',  label: 'Yesterday' },
    { key: 'this_week',  label: 'This Week' },
    { key: 'this_month', label: 'This Month' },
    { key: 'this_fy',    label: 'This FY' },
    { key: 'custom',     label: 'Custom' },
];

function getDateRange(period: Period, customFrom: string, customTo: string): [string, string] {
    const today = erpDateKey();
    switch (period) {
        case 'today': return [today, today];
        case 'yesterday': {
            const day = shiftCalendarDay(today, -1);
            return [day, day];
        }
        case 'this_week': return [erpWeekStart(today), today];
        case 'this_month': return [today.slice(0, 7) + '-01', today];
        case 'this_fy': {
            const [year, month] = today.split('-').map(Number);
            return [String(month >= 4 ? year : year - 1) + '-04-01', today];
        }
        case 'custom': return customFrom && customTo ? [customFrom, customTo] : [today, today];
    }
}

function periodLabel(period: Period, from: string, to: string): string {
    if (period === 'custom') return from === to ? from : `${from} – ${to}`;
    return PERIOD_LABELS.find(p => p.key === period)?.label ?? '';
}

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

interface Expense { id: string; amount: number; category: string; date: string; description: string; }
interface Purchase { id: string; totalAmount: number; invoiceDate: string; supplierName?: string; invoiceNumber?: string; }

type ReportTab = 'summary' | 'pl' | 'balance' | 'daybook';

export default function FinancialReportsPage() {
    const { tenantId } = useAuth();
    const today = erpDateKey();

    const [tab, setTab] = useState<ReportTab>('summary');
    const [period, setPeriod] = useState<Period>('this_month');
    const [customFrom, setCustomFrom] = useState(today.slice(0, 7) + '-01');
    const [customTo, setCustomTo]     = useState(today);

    const position = useBusinessPosition(tab === 'balance' ? tenantId : null);
    const positionRows = [
        ['Partner Worklist dues', position.figures.partnerDue],
        ['POS Khata dues', position.figures.posDue],
        ['Unlinked B2B invoices', position.figures.unlinkedDue],
        ['Total customer receivables', position.figures.retailerOutstanding],
        ['Inventory value at selling price', position.figures.inventoryValue],
        ['Supplier dues', position.figures.supplierOutstanding],
        ['Net position', position.figures.netPosition],
    ] as const;

    const [from, to] = getDateRange(period, customFrom, customTo);
    const sales = useAnalyticsCollection(tenantId, 'salesOrders');
    const expenseRecords = useAnalyticsCollection(tenantId, 'expenses');
    const purchaseRecords = useAnalyticsCollection(tenantId, 'supplierInvoices');
    const loading = tab === 'balance' ? position.loading : sales.loading || expenseRecords.loading || purchaseRecords.loading;
    const error = tab === 'balance' ? position.error : sales.error || expenseRecords.error || purchaseRecords.error;

    const orders = useMemo(() => sales.docs.flatMap(doc => {
        const raw = doc.data();
        const bill = resolveSalesBill(doc.id, raw);
        if (!bill || bill.date < from || bill.date > to) return [];
        const tax = netSalesFigures(raw, bill);
        return [{ ...bill, taxable: tax.taxable, tax: tax.totalTax }];
    }), [sales.docs, from, to]);

    const expenses = useMemo(() => expenseRecords.docs.flatMap(doc => {
        const raw = doc.data();
        const date = erpRecordDate(raw.date) ?? erpRecordDate(raw.createdAt);
        if (!date || date < from || date > to) return [];
        return [{ ...raw, id: doc.id, date, amount: Number(raw.amount) || 0 } as Expense];
    }), [expenseRecords.docs, from, to]);

    const purchases = useMemo(() => purchaseRecords.docs.flatMap(doc => {
        const raw = doc.data();
        const date = erpRecordDate(raw.invoiceDate) ?? erpRecordDate(raw.createdAt);
        if (!date || date < from || date > to) return [];
        return [{ ...raw, id: doc.id, invoiceDate: date, totalAmount: Number(raw.netAmount ?? raw.totalAmount) || 0 } as Purchase];
    }), [purchaseRecords.docs, from, to]);

    // ── Derived metrics ──────────────────────────────────────────────────────
    const metrics = useMemo(() => {
        const totalSales   = orders.reduce((s, o) => s + o.netSales, 0);
        const totalTaxable = orders.reduce((s, o) => s + o.taxable, 0);
        const totalGst     = orders.reduce((s, o) => s + o.tax, 0);
        const totalExpenses = expenses.reduce((s, e) => s + (e.amount || 0), 0);
        const totalPurchases = purchases.reduce((s, p) => s + (p.totalAmount || 0), 0);

        const cashIn  = orders.filter(o => o.paymentMode?.trim().toLowerCase() === 'cash').reduce((s, o) => s + o.appliedPaid, 0);
        const cashOut = expenses.reduce((s, e) => s + (e.amount || 0), 0);
        const paymentsReceived = orders.reduce((s, o) => s + o.appliedPaid, 0);
        const purchasesAndExpenses = totalPurchases + totalExpenses;

        const billedLessCosts = totalSales - totalPurchases - totalExpenses;
        const billedLessTaxAndCosts   = billedLessCosts - totalGst;

        const expByCategory: Record<string, number> = {};
        for (const e of expenses) {
            expByCategory[e.category || 'Others'] = (expByCategory[e.category || 'Others'] || 0) + e.amount;
        }

        return {
            totalSales, totalTaxable, totalGst, totalExpenses, totalPurchases,
            cashIn, cashOut, paymentsReceived, purchasesAndExpenses,
            billedLessCosts, billedLessTaxAndCosts, expByCategory,
            orderCount: orders.length,
        };
    }, [orders, expenses, purchases]);

    // ── Day Book entries ────────────────────────────────────────────────────
    const dayBook = useMemo(() => {
        const entries: { date: string; description: string; debit: number; credit: number; type: string; ref: string }[] = [];
        for (const o of orders) {
            entries.push({ date: o.date, description: `Net sale — ${o.customerName}`, debit: 0, credit: o.netSales, type: 'sale', ref: o.billNumber });
        }
        for (const p of purchases) {
            entries.push({ date: p.invoiceDate, description: `Purchase — ${p.supplierName || 'Supplier'}`, debit: p.totalAmount || 0, credit: 0, type: 'purchase', ref: p.invoiceNumber || p.id });
        }
        for (const e of expenses) {
            entries.push({ date: e.date, description: e.description || e.category, debit: e.amount || 0, credit: 0, type: 'expense', ref: e.id });
        }
        entries.sort((a, b) => a.date.localeCompare(b.date));
        let balance = 0;
        return entries.map(e => { balance = balance + e.credit - e.debit; return { ...e, balance }; });
    }, [orders, expenses, purchases]);

    // ── CSV export ───────────────────────────────────────────────────────────
    const exportCSV = () => {
        const periodStr = periodLabel(period, from, to);
        let rows: string[][] = [];
        if (tab === 'summary') {
            rows = [
                [`Business Summary — ${periodStr}`], [''],
                ['Metric', 'Amount'],
                ['Net Sales (B2B + POS)', String(metrics.totalSales)],
                ['Total Purchases', String(metrics.totalPurchases)],
                ['Total Expenses', String(metrics.totalExpenses)],
                ['Cash Applied to Sales', String(metrics.cashIn)],
                ['Cash Out', String(metrics.cashOut)],
                ['Payments Applied to Selected Bills', String(metrics.paymentsReceived)],
                ['Purchases and Expenses', String(metrics.purchasesAndExpenses)],
                ['Net sales less purchases and expenses', String(metrics.billedLessCosts)],
                ['Net sales less sales GST, purchases and expenses', String(metrics.billedLessTaxAndCosts)],
            ];
        } else if (tab === 'pl') {
            rows = [
                [`Sales and Expenses — ${periodStr}`], [''],
                ['INCOME', ''], ['Net Revenue', String(metrics.totalSales)],
                ['  Taxable (Ex-GST)', String(metrics.totalTaxable)],
                ['  GST on Sales', String(metrics.totalGst)], [''],
                ['EXPENSES', ''],
                ...Object.entries(metrics.expByCategory).map(([k, v]) => [k, String(v)]),
                ['Total Expenses', String(metrics.totalExpenses)], [''],
                ['Net sales less purchases and expenses', String(metrics.billedLessCosts)],
                ['Net sales less sales GST, purchases and expenses', String(metrics.billedLessTaxAndCosts)],
            ];
        } else if (tab === 'daybook') {
            rows = [['Date', 'Description', 'Ref', 'Debit', 'Credit', 'Balance'],
                ...dayBook.map(e => [e.date, e.description, e.ref, String(e.debit), String(e.credit), String(e.balance)])];
        } else if (tab === 'balance') {
            rows = [['Business Position — Current balances'], ['Metric', 'Amount'],
                ...positionRows.map(([name, value]) => [name, String(value)])];
        }
        const blob = new Blob(['﻿' + rows.map(r => r.join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = `${tab.toUpperCase()}_${from}_${to}.csv`; a.click();
    };

    const card: React.CSSProperties = { background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderRadius: '14px', padding: '1.5rem' };
    const tabBtn = (t: ReportTab, label: string, icon: React.ReactNode) => (
        <button onClick={() => setTab(t)} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.6rem 1.1rem', borderRadius: '10px', border: 'none', cursor: 'pointer', fontWeight: tab === t ? 700 : 400, background: tab === t ? 'var(--primary-light)' : 'transparent', color: tab === t ? '#fff' : 'var(--text-secondary)', font: 'inherit', fontSize: '0.88rem', transition: 'all 0.15s' }}>
            {icon}{label}
        </button>
    );

    const periodResultColor = metrics.billedLessTaxAndCosts >= 0 ? '#10b981' : '#ef4444';
    const label = periodLabel(period, from, to);

    return (
        <div className="animate-fade-in" style={{ width: '100%' }}>

            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                    <h1 className="primary-gradient-text" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <BarChart3 size={32} /> Financial Reports
                    </h1>
                    <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>Sales include B2B and POS bills after returns, grouped by invoice date. Online orders are separate.</p>
                </div>
                <button onClick={exportCSV} disabled={loading || Boolean(error)} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.75rem 1.5rem', background: 'var(--primary-light)', color: '#fff', border: 'none', borderRadius: '10px', cursor: 'pointer', fontWeight: 600, font: 'inherit' }}>
                    <Download size={17} /> Export CSV
                </button>
            </div>

            {/* Period filter + tabs */}
            <div style={{ ...card, marginBottom: '1.25rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: period === 'custom' ? '0.85rem' : 0 }}>
                    <Calendar size={18} style={{ color: 'var(--primary-light)', flexShrink: 0 }} />
                    {PERIOD_LABELS.map(({ key, label: lbl }) => (
                        <button key={key} onClick={() => setPeriod(key)}
                            style={{ padding: '0.4rem 0.9rem', borderRadius: '8px', border: '1px solid', cursor: 'pointer', fontWeight: period === key ? 700 : 500, fontSize: '0.83rem', font: 'inherit', transition: 'all 0.15s', background: period === key ? 'var(--primary)' : 'var(--surface-base)', color: period === key ? '#fff' : 'var(--text-secondary)', borderColor: period === key ? 'var(--primary)' : 'var(--surface-border)' }}>
                            {lbl}
                        </button>
                    ))}
                    <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.35rem', background: 'var(--surface-base)', borderRadius: '12px', padding: '0.2rem' }}>
                        {tabBtn('summary', 'Summary', <ArrowUpCircle size={15} />)}
                        {tabBtn('pl', 'Sales and Expenses', <TrendingUp size={15} />)}
                        {tabBtn('balance', 'Business Position', <FileText size={15} />)}
                        {tabBtn('daybook', 'Day Book', <BookOpen size={15} />)}
                    </div>
                </div>
                {period === 'custom' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
                        <span style={{ fontSize: '0.83rem', color: 'var(--text-secondary)', fontWeight: 600 }}>From</span>
                        <input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)}
                            style={{ padding: '0.4rem 0.6rem', borderRadius: '8px', border: '1px solid var(--surface-border)', fontSize: '0.85rem', background: 'var(--surface-base)', color: 'var(--text-primary)', fontFamily: 'inherit' }} />
                        <span style={{ fontSize: '0.83rem', color: 'var(--text-secondary)', fontWeight: 600 }}>To</span>
                        <input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)}
                            style={{ padding: '0.4rem 0.6rem', borderRadius: '8px', border: '1px solid var(--surface-border)', fontSize: '0.85rem', background: 'var(--surface-base)', color: 'var(--text-primary)', fontFamily: 'inherit' }} />
                    </div>
                )}
            </div>

            {error ? <p role="alert">Financial report figures couldn’t be loaded.</p> : loading ? (
                <div style={{ textAlign: 'center', padding: '4rem' }}><Loader2 className="animate-spin" size={36} style={{ margin: '0 auto' }} /></div>
            ) : (
                <>
                    {/* ── Summary Tab ── */}
                    {tab === 'summary' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                            <h3 style={{ margin: 0, fontWeight: 800, fontSize: '1rem', color: 'var(--text-secondary)' }}>
                                Business Summary — {label}
                            </h3>
                            {/* Top KPI row */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: '1rem' }}>
                                {[
                                    { label: 'Net Sales (B2B + POS)', value: metrics.totalSales, color: '#10b981', icon: <TrendingUp size={18} /> },
                                    { label: 'Total Purchases', value: metrics.totalPurchases, color: '#6366f1', icon: <ArrowDownCircle size={18} /> },
                                    { label: 'Total Expenses', value: metrics.totalExpenses, color: '#ef4444', icon: <TrendingDown size={18} /> },
                                    { label: 'Net sales less purchases and expenses', value: metrics.billedLessCosts, color: metrics.billedLessCosts >= 0 ? '#10b981' : '#ef4444', icon: <BarChart3 size={18} /> },
                                    { label: 'Net sales less sales GST, purchases and expenses', value: metrics.billedLessTaxAndCosts, color: periodResultColor, icon: metrics.billedLessTaxAndCosts >= 0 ? <TrendingUp size={18} /> : <TrendingDown size={18} /> },
                                ].map(s => (
                                    <div key={s.label} style={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderLeft: `4px solid ${s.color}`, borderRadius: '14px', padding: '1.25rem' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: s.color, marginBottom: '0.4rem', fontSize: '0.73rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.05em' }}>{s.icon}{s.label}</div>
                                        <div style={{ fontSize: '1.2rem', fontWeight: 800, color: s.color }}>₹{fmtINR(s.value)}</div>
                                    </div>
                                ))}
                            </div>

                            {/* Cash flow + payments row */}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: '1rem' }}>
                                {[
                                    { label: 'Cash Applied to Sales', value: metrics.cashIn, color: '#10b981', icon: <ArrowUpCircle size={18} /> },
                                    { label: 'Cash Out', value: metrics.cashOut, color: '#f59e0b', icon: <ArrowDownCircle size={18} /> },
                                    { label: 'Payments Applied to Selected Bills', value: metrics.paymentsReceived, color: '#22c55e', icon: <ArrowUpCircle size={18} /> },
                                    { label: 'Purchases and Expenses', value: metrics.purchasesAndExpenses, color: '#ec4899', icon: <ArrowDownCircle size={18} /> },
                                    { label: 'GST on Sales', value: metrics.totalGst, color: '#f59e0b', icon: <FileText size={18} /> },
                                ].map(s => (
                                    <div key={s.label} style={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderLeft: `4px solid ${s.color}`, borderRadius: '14px', padding: '1.25rem' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: s.color, marginBottom: '0.4rem', fontSize: '0.73rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.05em' }}>{s.icon}{s.label}</div>
                                        <div style={{ fontSize: '1.2rem', fontWeight: 800 }}>₹{fmtINR(s.value)}</div>
                                    </div>
                                ))}
                            </div>

                            {/* Summary table */}
                            <div style={card}>
                                <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '0.9rem' }}>
                                    <tbody>
                                        {[
                                            { label: 'Net Sales (after returns)', value: metrics.totalSales, color: '#10b981' },
                                            { label: '  Taxable Value (Ex-GST)', value: metrics.totalTaxable, color: undefined },
                                            { label: '  GST on Sales', value: metrics.totalGst, color: '#f59e0b' },
                                            { label: 'Total Purchases', value: metrics.totalPurchases, color: '#6366f1' },
                                            { label: 'Total Expenses', value: metrics.totalExpenses, color: '#ef4444' },
                                            { label: 'Cash Payments Applied to Selected Bills', value: metrics.cashIn, color: '#10b981' },
                                            { label: 'Cash Out (Expenses)', value: metrics.cashOut, color: '#f59e0b' },
                                            { label: 'Payments Applied to Selected Bills', value: metrics.paymentsReceived, color: '#22c55e' },
                                            { label: 'Purchases and Expenses', value: metrics.purchasesAndExpenses, color: '#ec4899' },
                                            { label: 'Net sales less purchases and expenses', value: metrics.billedLessCosts, color: metrics.billedLessCosts >= 0 ? '#10b981' : '#ef4444' },
                                            { label: 'Net sales less sales GST, purchases and expenses', value: metrics.billedLessTaxAndCosts, color: periodResultColor },
                                        ].map(({ label: l, value, color }) => (
                                            <tr key={l} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                                <td style={{ padding: '0.65rem 1rem', color: 'var(--text-secondary)' }}>{l}</td>
                                                <td style={{ padding: '0.65rem 1rem', textAlign: 'right', fontWeight: 700, color: color || 'var(--text-primary)' }}>₹{fmtINR(value)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {/* ── Sales and Expenses Tab ── */}
                    {tab === 'pl' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: '1rem' }}>
                                {[
                                    { label: 'Net Revenue', value: `₹${fmtINR(metrics.totalSales)}`, color: '#10b981', icon: <TrendingUp size={18} /> },
                                    { label: 'Taxable (Ex GST)', value: `₹${fmtINR(metrics.totalTaxable)}`, color: '#6366f1', icon: <BarChart3 size={18} /> },
                                    { label: 'GST on Sales', value: `₹${fmtINR(metrics.totalGst)}`, color: '#f59e0b', icon: <FileText size={18} /> },
                                    { label: 'Total Expenses', value: `₹${fmtINR(metrics.totalExpenses)}`, color: '#ef4444', icon: <TrendingDown size={18} /> },
                                    { label: 'Net sales less sales GST, purchases and expenses', value: `₹${fmtINR(metrics.billedLessTaxAndCosts)}`, color: periodResultColor, icon: metrics.billedLessTaxAndCosts >= 0 ? <TrendingUp size={18} /> : <TrendingDown size={18} /> },
                                ].map(s => (
                                    <div key={s.label} style={{ background: 'var(--surface-raised)', border: '1px solid var(--surface-border)', borderLeft: `4px solid ${s.color}`, borderRadius: '14px', padding: '1.25rem' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: s.color, marginBottom: '0.4rem', fontSize: '0.73rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.05em' }}>{s.icon}{s.label}</div>
                                        <div style={{ fontSize: '1.2rem', fontWeight: 800, color: s.label === 'Net sales less sales GST, purchases and expenses' ? periodResultColor : 'inherit' }}>{s.value}</div>
                                    </div>
                                ))}
                            </div>
                            <div style={card}>
                                <h3 style={{ marginBottom: '1.25rem', fontWeight: 800, fontSize: '1.05rem' }}>
                                    Sales and Expenses — {label}
                                </h3>
                                <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '0.9rem' }}>
                                    <tbody>
                                        <tr style={{ background: 'hsla(152,60%,40%,0.06)' }}>
                                            <td colSpan={2} style={{ padding: '0.65rem 1rem', fontWeight: 800, fontSize: '0.82rem', textTransform: 'uppercase' as const, letterSpacing: '0.06em', color: '#10b981' }}>INCOME</td>
                                        </tr>
                                        {[['Net Sales (after returns)', `₹${fmtINR(metrics.totalSales)}`], ['  Taxable Value (Ex-GST)', `₹${fmtINR(metrics.totalTaxable)}`], ['  GST on Sales', `₹${fmtINR(metrics.totalGst)}`], [`  Invoices (${metrics.orderCount})`, '']].map(([k, v]) => (
                                            <tr key={k} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                                <td style={{ padding: '0.65rem 1.25rem', color: 'var(--text-secondary)' }}>{k}</td>
                                                <td style={{ padding: '0.65rem 1rem', textAlign: 'right', fontWeight: 600 }}>{v}</td>
                                            </tr>
                                        ))}
                                        <tr style={{ background: 'hsla(0,84%,60%,0.06)', borderTop: '2px solid var(--surface-border)' }}>
                                            <td colSpan={2} style={{ padding: '0.65rem 1rem', fontWeight: 800, fontSize: '0.82rem', textTransform: 'uppercase' as const, letterSpacing: '0.06em', color: '#ef4444' }}>EXPENSES</td>
                                        </tr>
                                        {Object.entries(metrics.expByCategory).length > 0
                                            ? Object.entries(metrics.expByCategory).map(([k, v]) => (
                                                <tr key={k} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                                    <td style={{ padding: '0.65rem 1.25rem', color: 'var(--text-secondary)' }}>{k}</td>
                                                    <td style={{ padding: '0.65rem 1rem', textAlign: 'right', fontWeight: 600, color: '#ef4444' }}>₹{fmtINR(v)}</td>
                                                </tr>
                                            ))
                                            : <tr><td colSpan={2} style={{ padding: '0.65rem 1.25rem', color: 'var(--text-tertiary)', fontStyle: 'italic' }}>No expenses in this period</td></tr>
                                        }
                                        <tr style={{ borderTop: '1px solid var(--surface-border)' }}>
                                            <td style={{ padding: '0.65rem 1.25rem', fontWeight: 700 }}>Total Expenses</td>
                                            <td style={{ padding: '0.65rem 1rem', textAlign: 'right', fontWeight: 700, color: '#ef4444' }}>₹{fmtINR(metrics.totalExpenses)}</td>
                                        </tr>
                                        <tr style={{ background: 'var(--surface-base)', borderTop: '3px solid var(--surface-border)' }}>
                                            <td colSpan={2} style={{ padding: '0.65rem 1rem', fontWeight: 800, fontSize: '0.82rem', textTransform: 'uppercase' as const, letterSpacing: '0.06em', color: periodResultColor }}>Period totals</td>
                                        </tr>
                                        <tr style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                            <td style={{ padding: '0.65rem 1.25rem', color: 'var(--text-secondary)' }}>Net sales less purchases and expenses</td>
                                            <td style={{ padding: '0.65rem 1rem', textAlign: 'right', fontWeight: 700, color: metrics.billedLessCosts >= 0 ? '#10b981' : '#ef4444' }}>₹{fmtINR(metrics.billedLessCosts)}</td>
                                        </tr>
                                        <tr style={{ background: metrics.billedLessTaxAndCosts >= 0 ? 'hsla(160,84%,39%,0.08)' : 'hsla(0,84%,60%,0.08)' }}>
                                            <td style={{ padding: '1rem 1.25rem', fontWeight: 900, fontSize: '1rem' }}>Net sales less sales GST, purchases and expenses</td>
                                            <td style={{ padding: '1rem', textAlign: 'right', fontWeight: 900, fontSize: '1.15rem', color: periodResultColor }}>₹{fmtINR(metrics.billedLessTaxAndCosts)}</td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {tab === 'balance' && (
                        <div style={card}>
                            <h3 style={{ marginBottom: '1rem', fontWeight: 800 }}>Business Position</h3>
                            <p style={{ marginBottom: '1rem', color: 'var(--text-secondary)' }}>Current balances from the tenant ledger and inventory.</p>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <tbody>
                                    {positionRows.map(([name, value]) => (
                                        <tr key={name} style={{ borderBottom: '1px solid var(--surface-border)' }}>
                                            <th scope="row" style={{ padding: '0.65rem', textAlign: 'left' }}>{name}</th>
                                            <td style={{ padding: '0.65rem', textAlign: 'right' }}>₹{fmtINR(value)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {/* ── Day Book Tab ── */}
                    {tab === 'daybook' && (
                        <div style={card}>
                            <h3 style={{ marginBottom: '1.5rem', fontWeight: 800, fontSize: '1.05rem' }}>Day Book — {label}</h3>
                            {dayBook.length === 0 ? (
                                <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>
                                    <BookOpen size={40} style={{ margin: '0 auto 1rem', opacity: 0.3 }} />
                                    <p>No transactions in this period</p>
                                </div>
                            ) : (
                                <div style={{ overflowX: 'auto' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '0.87rem' }}>
                                        <thead>
                                            <tr style={{ background: 'var(--surface-base)' }}>
                                                {['Date', 'Description', 'Ref', 'Debit', 'Credit', 'Balance'].map(h => (
                                                    <th key={h} style={{ padding: '0.75rem 0.9rem', textAlign: ['Debit', 'Credit', 'Balance'].includes(h) ? 'right' : 'left', fontWeight: 700, color: 'var(--text-secondary)', fontSize: '0.78rem', textTransform: 'uppercase' as const, borderBottom: '2px solid var(--surface-border)', whiteSpace: 'nowrap' as const }}>{h}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {dayBook.map((e, i) => (
                                                <tr key={i} style={{ borderBottom: '1px solid var(--surface-border)', background: e.type === 'expense' ? 'hsla(0,84%,60%,0.03)' : e.type === 'purchase' ? 'hsla(234,89%,74%,0.04)' : 'transparent' }}>
                                                    <td style={{ padding: '0.6rem 0.9rem', whiteSpace: 'nowrap' as const }}>{e.date}</td>
                                                    <td style={{ padding: '0.6rem 0.9rem', maxWidth: '280px' }}>{e.description}</td>
                                                    <td style={{ padding: '0.6rem 0.9rem', fontFamily: 'monospace', fontSize: '0.76rem', color: 'var(--text-tertiary)' }}>{e.ref.slice(0, 12)}</td>
                                                    <td style={{ padding: '0.6rem 0.9rem', textAlign: 'right', color: e.debit ? '#ef4444' : 'var(--text-tertiary)' }}>{e.debit ? `₹${fmtINR(e.debit)}` : '—'}</td>
                                                    <td style={{ padding: '0.6rem 0.9rem', textAlign: 'right', color: e.credit ? '#10b981' : 'var(--text-tertiary)' }}>{e.credit ? `₹${fmtINR(e.credit)}` : '—'}</td>
                                                    <td style={{ padding: '0.6rem 0.9rem', textAlign: 'right', fontWeight: 700, color: e.balance >= 0 ? '#10b981' : '#ef4444' }}>₹{fmtINR(e.balance)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                        <tfoot>
                                            <tr style={{ background: 'var(--surface-base)', fontWeight: 800, borderTop: '2px solid var(--surface-border)' }}>
                                                <td colSpan={3} style={{ padding: '0.75rem 0.9rem' }}>CLOSING BALANCE</td>
                                                <td style={{ padding: '0.75rem 0.9rem', textAlign: 'right', color: '#ef4444' }}>₹{fmtINR(dayBook.reduce((s, e) => s + e.debit, 0))}</td>
                                                <td style={{ padding: '0.75rem 0.9rem', textAlign: 'right', color: '#10b981' }}>₹{fmtINR(dayBook.reduce((s, e) => s + e.credit, 0))}</td>
                                                <td style={{ padding: '0.75rem 0.9rem', textAlign: 'right', color: (dayBook[dayBook.length - 1]?.balance ?? 0) >= 0 ? '#10b981' : '#ef4444' }}>₹{fmtINR(dayBook[dayBook.length - 1]?.balance ?? 0)}</td>
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
