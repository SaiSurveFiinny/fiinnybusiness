// Field sales workspace for a sales rep: start/end the day with GPS, log
// visits to customers and leads, manage own leads, attendance and expense
// claims. Reads and writes only the signed-in rep's own records (the rules
// enforce the same). See services/fieldSalesService.ts.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { getDocs } from 'firebase/firestore';
import {
    MapPin, Play, Square, Plus, Users, CalendarCheck, Wallet, History, Navigation, Loader2, Trash2, X,
} from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useHashTab } from '../hooks/useHashTab';
import { useLiveQuery } from '../hooks/useLiveQuery';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';
import { fmtINR } from '../utils/gstCalculator';
import { deleteDoc } from 'firebase/firestore';
import {
    ATTENDANCE_STATUSES, EXPENSE_CATEGORIES, FS_COLLECTIONS, LEAD_STATUSES, VISIT_PURPOSES,
    addTrackPoint, closeForgottenDay, createLead, dateKeysBetween, endDay, fileExpense, fmtDateKey, fmtTime, getCurrentFix,
    istDateKey, istDaysAgo, istMonthStart, logVisit, mapsRouteUrl, markAttendance, sessionPath,
    startDay, subscribeOwn, subscribeOwnLeads, unendedSessions, updateLead,
    type Actor, type AttendanceStatus, type DaySession, type ExpenseCategory, type LeadInput,
    type LeadStatus, type PartyType, type SalesAttendance, type SalesExpense, type SalesLead,
    type SalesVisit, type VisitPurpose,
} from '../services/fieldSalesService';
import './FieldSales.css';

const TABS = ['today', 'leads', 'attendance', 'expenses', 'history'] as const;
type Tab = typeof TABS[number];
const TRACK_INTERVAL_MS = 15 * 60 * 1000;

interface Customer { id: string; name: string; district: string }

export default function FieldSalesPage() {
    const { t } = useTranslation();
    const { currentUser, tenantId, userName, assignedDistricts, assignedRetailers } = useAuth();
    const { showToast } = useToast();
    const [tab, setTab] = useHashTab(TABS, 'today', 'fiinny-tab-field-sales');

    const uid = currentUser?.uid ?? '';
    const me: Actor = useMemo(() => ({
        uid,
        name: userName || currentUser?.displayName || currentUser?.email || 'Sales',
    }), [uid, userName, currentUser]);

    const today = istDateKey();
    const historyFrom = istDaysAgo(30);
    const monthStart = istMonthStart();

    const sessions = useLiveQuery<DaySession>((ok, fail) => (tenantId && uid
        ? subscribeOwn(db, tenantId, FS_COLLECTIONS.sessions, uid, historyFrom, today, ok, fail) : null),
    [tenantId, uid, historyFrom, today]);
    const visits = useLiveQuery<SalesVisit>((ok, fail) => (tenantId && uid
        ? subscribeOwn(db, tenantId, FS_COLLECTIONS.visits, uid, historyFrom, today, ok, fail) : null),
    [tenantId, uid, historyFrom, today]);
    const leads = useLiveQuery<SalesLead>((ok, fail) => (tenantId && uid
        ? subscribeOwnLeads(db, tenantId, uid, ok, fail) : null), [tenantId, uid]);
    const attendance = useLiveQuery<SalesAttendance>((ok, fail) => (tenantId && uid
        ? subscribeOwn(db, tenantId, FS_COLLECTIONS.attendance, uid, monthStart, today, ok, fail) : null),
    [tenantId, uid, monthStart, today]);
    const expenses = useLiveQuery<SalesExpense>((ok, fail) => (tenantId && uid
        ? subscribeOwn(db, tenantId, FS_COLLECTIONS.expenses, uid, istDaysAgo(60), today, ok, fail) : null),
    [tenantId, uid, today]);

    // Customers this rep may visit: their assigned retailers ∪ retailers in their
    // assigned districts. Neither configured → none, exactly as useSalesFilter.ts
    // (and the mobile app) scope a sales user; leads still work without them.
    const [customers, setCustomers] = useState<Customer[]>([]);
    useEffect(() => {
        if (!tenantId) return;
        let cancelled = false;
        getDocs(getTenantCollection(db, tenantId, 'retailers')).then(snap => {
            const districts = (assignedDistricts ?? []).map(d => d.toLowerCase());
            const ids = assignedRetailers ?? [];
            const rows = snap.docs
                .map(d => {
                    const r = d.data() as { name?: string; district?: string; isDeleted?: boolean; deleted?: boolean };
                    return { id: d.id, name: r.name || '—', district: r.district || '', deleted: r.isDeleted === true || r.deleted === true };
                })
                .filter(r => !r.deleted)
                .filter(r => ids.includes(r.id) || districts.includes(r.district.toLowerCase()))
                .map(({ id, name, district }) => ({ id, name, district }))
                .sort((a, b) => a.name.localeCompare(b.name));
            if (!cancelled) setCustomers(rows);
        }).catch(() => { if (!cancelled) setCustomers([]); });
        return () => { cancelled = true; };
    }, [tenantId, assignedDistricts, assignedRetailers]);

    // Latest first: a rep may start and end more than one day session on the same date.
    const todaySessions = sessions.rows
        .filter(s => s.dateKey === today)
        .sort((a, b) => (b.startedAt?.toMillis() ?? Number.MAX_SAFE_INTEGER) - (a.startedAt?.toMillis() ?? Number.MAX_SAFE_INTEGER));
    const openSession = todaySessions.find(s => s.status === 'open') ?? null;
    const closedToday = todaySessions.find(s => s.status === 'closed') ?? null;
    const forgottenDays = unendedSessions(sessions.rows, today);
    const todayVisits = visits.rows.filter(v => v.dateKey === today);

    // Best-effort route points every 15 minutes while the day is open and this page is open.
    useEffect(() => {
        if (!openSession || !tenantId) return;
        const sessionId = openSession.id;
        const timer = window.setInterval(async () => {
            if (document.visibilityState !== 'visible') return;
            const fix = await getCurrentFix();
            if (fix) addTrackPoint(db, tenantId, sessionId, fix).catch(() => undefined);
        }, TRACK_INTERVAL_MS);
        return () => window.clearInterval(timer);
    }, [openSession?.id, tenantId]); // eslint-disable-line react-hooks/exhaustive-deps

    const [busy, setBusy] = useState(false);
    const [visitOpen, setVisitOpen] = useState(false);
    const [leadOpen, setLeadOpen] = useState(false);

    const fail = (e: unknown) => {
        console.error('[FieldSales]', e);
        showToast(t('fieldSales.errors.saveFailed'), 'error');
    };

    const onStartDay = async () => {
        if (!tenantId) return;
        setBusy(true);
        try {
            const fix = await getCurrentFix();
            await startDay(db, tenantId, me, fix);
            showToast(fix ? t('fieldSales.today.started') : t('fieldSales.today.startedNoGps'), fix ? 'success' : 'warning');
        } catch (e) { fail(e); } finally { setBusy(false); }
    };

    const onEndDay = async () => {
        if (!tenantId || !openSession) return;
        if (!window.confirm(t('fieldSales.today.confirmEnd'))) return;
        setBusy(true);
        try {
            const fix = await getCurrentFix();
            const km = await endDay(db, tenantId, openSession, visits.rows, fix);
            showToast(t('fieldSales.today.ended', { km }), 'success');
        } catch (e) { fail(e); } finally { setBusy(false); }
    };

    const onCloseForgotten = async (session: DaySession) => {
        if (!tenantId) return;
        setBusy(true);
        try {
            await closeForgottenDay(db, tenantId, session, visits.rows);
            showToast(t('fieldSales.today.forgottenClosed', { date: fmtDateKey(session.dateKey) }), 'success');
        } catch (e) { fail(e); } finally { setBusy(false); }
    };

    const loadError = sessions.error || visits.error || leads.error || attendance.error || expenses.error;

    return (
        <div className="fs-page animate-fade-in">
            <header className="fs-head">
                <div>
                    <h1 className="fs-title">{t('fieldSales.title')}</h1>
                    <p className="fs-sub">{t('fieldSales.subtitle')}</p>
                </div>
            </header>

            {loadError && <div className="fs-alert" role="alert">{t('fieldSales.errors.loadFailed')}</div>}

            <nav className="fs-tabs" aria-label={t('fieldSales.title')}>
                {TABS.map(id => (
                    <button key={id} type="button" className={`fs-tab ${tab === id ? 'is-active' : ''}`} onClick={() => setTab(id as Tab)}>
                        {id === 'today' && <MapPin size={15} />}
                        {id === 'leads' && <Users size={15} />}
                        {id === 'attendance' && <CalendarCheck size={15} />}
                        {id === 'expenses' && <Wallet size={15} />}
                        {id === 'history' && <History size={15} />}
                        {t(`fieldSales.tabs.${id}`)}
                    </button>
                ))}
            </nav>

            {tab === 'today' && (
                <section className="fs-stack">
                    {forgottenDays.map(s => (
                        <div key={s.id} className="fs-card fs-day" role="status">
                            <div className="fs-day-status">{t('fieldSales.today.forgotten', { date: fmtDateKey(s.dateKey) })}</div>
                            <button type="button" className="btn btn-secondary" disabled={busy || visits.loading} onClick={() => onCloseForgotten(s)}>
                                <Square size={16} /> {t('fieldSales.today.closeForgotten')}
                            </button>
                        </div>
                    ))}
                    <div className="fs-card fs-day">
                        <div>
                            <div className="fs-label">{fmtDateKey(today)}</div>
                            {openSession && (
                                <div className="fs-day-status">
                                    <span className="fs-dot fs-dot--live" />
                                    {t('fieldSales.today.inProgress', { time: fmtTime(openSession.startedAt) })}
                                </div>
                            )}
                            {!openSession && closedToday && (
                                <div className="fs-day-status">
                                    {t('fieldSales.today.closed', {
                                        start: fmtTime(closedToday.startedAt), end: fmtTime(closedToday.endedAt),
                                        km: closedToday.distanceKm ?? 0,
                                    })}
                                </div>
                            )}
                            {!openSession && !closedToday && <div className="fs-day-status">{t('fieldSales.today.notStarted')}</div>}
                        </div>
                        <div className="fs-actions">
                            {openSession ? (
                                <>
                                    <button type="button" className="btn btn-primary" onClick={() => setVisitOpen(true)}>
                                        <Plus size={16} /> {t('fieldSales.visit.log')}
                                    </button>
                                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={onEndDay}>
                                        {busy ? <Loader2 size={16} className="fs-spin" /> : <Square size={16} />} {t('fieldSales.today.end')}
                                    </button>
                                </>
                            ) : (
                                <>
                                    <button type="button" className="btn btn-primary" disabled={busy} onClick={onStartDay}>
                                        {busy ? <Loader2 size={16} className="fs-spin" /> : <Play size={16} />} {t('fieldSales.today.start')}
                                    </button>
                                    <button type="button" className="btn btn-secondary" onClick={() => setVisitOpen(true)}>
                                        <Plus size={16} /> {t('fieldSales.visit.log')}
                                    </button>
                                </>
                            )}
                        </div>
                    </div>

                    <div className="fs-kpis">
                        <Kpi label={t('fieldSales.kpi.visitsToday')} value={todayVisits.length} />
                        <Kpi label={t('fieldSales.kpi.ordersToday')} value={fmtINR(sum(todayVisits.map(v => v.orderValue)))} />
                        <Kpi label={t('fieldSales.kpi.collectedToday')} value={fmtINR(sum(todayVisits.map(v => v.collectedAmount)))} />
                        <Kpi label={t('fieldSales.kpi.activeLeads')} value={leads.rows.filter(l => l.active && !['won', 'lost', 'not_interested'].includes(l.status)).length} />
                    </div>

                    <div className="fs-card">
                        <h2 className="fs-h2">{t('fieldSales.today.visits')}</h2>
                        {todayVisits.length === 0
                            ? <p className="fs-empty">{t('fieldSales.today.noVisits')}</p>
                            : <VisitList visits={todayVisits} />}
                    </div>
                </section>
            )}

            {tab === 'leads' && (
                <section className="fs-stack">
                    <div className="fs-row-between">
                        <h2 className="fs-h2">{t('fieldSales.leads.title')}</h2>
                        <button type="button" className="btn btn-primary" onClick={() => setLeadOpen(true)}>
                            <Plus size={16} /> {t('fieldSales.leads.add')}
                        </button>
                    </div>
                    {leads.rows.length === 0 && <p className="fs-empty">{t('fieldSales.leads.empty')}</p>}
                    <div className="fs-list">
                        {leads.rows.filter(l => l.active).map(lead => (
                            <div key={lead.id} className="fs-card fs-lead">
                                <div>
                                    <div className="fs-strong">{lead.name}</div>
                                    <div className="fs-muted">
                                        {[lead.contactPerson, lead.phone, lead.area].filter(Boolean).join(' · ') || '—'}
                                    </div>
                                    {lead.notes && <div className="fs-note">{lead.notes}</div>}
                                </div>
                                <div className="fs-lead-side">
                                    <select
                                        className="fs-input fs-input--sm"
                                        value={lead.status}
                                        aria-label={t('fieldSales.leads.status')}
                                        onChange={e => tenantId && updateLead(db, tenantId, lead.id, { status: e.target.value as LeadStatus }).catch(fail)}
                                    >
                                        {LEAD_STATUSES.map(s => <option key={s} value={s}>{t(`fieldSales.leadStatus.${s}`)}</option>)}
                                    </select>
                                    <button
                                        type="button"
                                        className="fs-icon-btn"
                                        title={t('fieldSales.leads.archive')}
                                        aria-label={t('fieldSales.leads.archive')}
                                        onClick={() => {
                                            if (tenantId && window.confirm(t('fieldSales.leads.confirmArchive'))) {
                                                updateLead(db, tenantId, lead.id, { active: false }).catch(fail);
                                            }
                                        }}
                                    >
                                        <Trash2 size={15} />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {tab === 'attendance' && (
                <AttendanceTab me={me} rows={attendance.rows} from={monthStart} to={today} onError={fail} />
            )}

            {tab === 'expenses' && (
                <ExpensesTab me={me} rows={expenses.rows} onError={fail} />
            )}

            {tab === 'history' && (
                <section className="fs-stack">
                    <h2 className="fs-h2">{t('fieldSales.history.title')}</h2>
                    {sessions.rows.length === 0 && <p className="fs-empty">{t('fieldSales.history.empty')}</p>}
                    <div className="fs-list">
                        {sessions.rows.map(s => {
                            const dayVisits = visits.rows.filter(v => v.sessionId === s.id);
                            const url = mapsRouteUrl(sessionPath(s, dayVisits));
                            return (
                                <div key={s.id} className="fs-card fs-lead">
                                    <div>
                                        <div className="fs-strong">{fmtDateKey(s.dateKey)}</div>
                                        <div className="fs-muted">
                                            {fmtTime(s.startedAt)} – {s.status === 'open' ? t('fieldSales.history.open') : fmtTime(s.endedAt)}
                                            {' · '}{t('fieldSales.history.visits', { count: s.visitCount ?? dayVisits.length })}
                                            {s.distanceKm != null && <> · {s.distanceKm} km</>}
                                        </div>
                                    </div>
                                    {url && (
                                        <a className="btn btn-secondary fs-btn-sm" href={url} target="_blank" rel="noopener noreferrer">
                                            <Navigation size={14} /> {t('fieldSales.history.route')}
                                        </a>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {visitOpen && (
                <VisitModal
                    me={me}
                    session={openSession}
                    customers={customers}
                    leads={leads.rows.filter(l => l.active)}
                    onClose={() => setVisitOpen(false)}
                    onError={fail}
                />
            )}
            {leadOpen && <LeadModal me={me} onClose={() => setLeadOpen(false)} onError={fail} />}
        </div>
    );
}

// ── Pieces ───────────────────────────────────────────────────────────────────
function sum(values: (number | null | undefined)[]): number {
    return values.reduce<number>((acc, v) => acc + (typeof v === 'number' && Number.isFinite(v) ? v : 0), 0);
}

function Kpi({ label, value }: { label: string; value: string | number }) {
    return (
        <div className="fs-card fs-kpi">
            <div className="fs-kpi-value">{value}</div>
            <div className="fs-label">{label}</div>
        </div>
    );
}

export function VisitList({ visits, showRep = false }: { visits: SalesVisit[]; showRep?: boolean }) {
    const { t } = useTranslation();
    return (
        <ul className="fs-visits">
            {visits.map(v => (
                <li key={v.id} className="fs-visit">
                    <div className="fs-visit-time">{fmtTime(v.visitedAt)}</div>
                    <div className="fs-visit-body">
                        <div className="fs-strong">
                            {v.partyName}
                            <span className={`fs-chip fs-chip--${v.partyType}`}>{t(`fieldSales.partyType.${v.partyType}`)}</span>
                        </div>
                        <div className="fs-muted">
                            {showRep && <>{v.salesExecutiveName} · </>}
                            {t(`fieldSales.purpose.${v.purpose}`)}
                            {v.leadStatus && <> · {t(`fieldSales.leadStatus.${v.leadStatus}`)}</>}
                            {v.orderValue ? <> · {t('fieldSales.visit.order')} {fmtINR(v.orderValue)}</> : null}
                            {v.collectedAmount ? <> · {t('fieldSales.visit.collected')} {fmtINR(v.collectedAmount)}</> : null}
                            {!v.location && <> · {t('fieldSales.visit.noGps')}</>}
                        </div>
                        {v.notes && <div className="fs-note">{v.notes}</div>}
                        {v.followUpDate && <div className="fs-note">{t('fieldSales.visit.followUpOn', { date: fmtDateKey(v.followUpDate) })}</div>}
                    </div>
                </li>
            ))}
        </ul>
    );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
    const { t } = useTranslation();
    return (
        <div className="fs-backdrop" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
            <div className="fs-modal" onClick={e => e.stopPropagation()}>
                <div className="fs-row-between">
                    <h2 className="fs-h2">{title}</h2>
                    <button type="button" className="fs-icon-btn" onClick={onClose} aria-label={t('fieldSales.common.close')}><X size={18} /></button>
                </div>
                {children}
            </div>
        </div>
    );
}

function VisitModal({ me, session, customers, leads, onClose, onError }: {
    me: Actor; session: DaySession | null; customers: Customer[]; leads: SalesLead[];
    onClose: () => void; onError: (e: unknown) => void;
}) {
    const { t } = useTranslation();
    const { tenantId } = useAuth();
    const { showToast } = useToast();
    const [partyType, setPartyType] = useState<PartyType>(customers.length ? 'customer' : 'lead');
    const [partyId, setPartyId] = useState('');
    const [search, setSearch] = useState('');
    const [purpose, setPurpose] = useState<VisitPurpose>('follow_up');
    const [leadStatus, setLeadStatus] = useState<LeadStatus>('interested');
    const [orderValue, setOrderValue] = useState('');
    const [collected, setCollected] = useState('');
    const [notes, setNotes] = useState('');
    const [followUp, setFollowUp] = useState('');
    const [saving, setSaving] = useState(false);

    const options = partyType === 'customer'
        ? customers.map(c => ({ id: c.id, name: c.name, meta: c.district }))
        : leads.map(l => ({ id: l.id, name: l.name, meta: l.area }));
    const q = search.trim().toLowerCase();
    const filtered = (q ? options.filter(o => o.name.toLowerCase().includes(q) || o.meta.toLowerCase().includes(q)) : options).slice(0, 50);
    const selected = options.find(o => o.id === partyId) ?? null;

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!tenantId || !selected) return;
        setSaving(true);
        try {
            const fix = await getCurrentFix();
            await logVisit(db, tenantId, me, session, {
                partyType,
                partyId: selected.id,
                partyName: selected.name,
                purpose,
                leadStatus: partyType === 'lead' ? leadStatus : null,
                orderValue: toAmount(orderValue),
                collectedAmount: toAmount(collected),
                notes,
                followUpDate: followUp || null,
            }, fix);
            showToast(fix ? t('fieldSales.visit.saved') : t('fieldSales.visit.savedNoGps'), fix ? 'success' : 'warning');
            onClose();
        } catch (err) { onError(err); } finally { setSaving(false); }
    };

    return (
        <Modal title={t('fieldSales.visit.log')} onClose={onClose}>
            {!session && <p className="fs-hint">{t('fieldSales.visit.noDayHint')}</p>}
            <form className="fs-form" onSubmit={submit}>
                <div className="fs-seg" role="radiogroup" aria-label={t('fieldSales.visit.whom')}>
                    {(['customer', 'lead'] as const).map(pt => (
                        <button key={pt} type="button" role="radio" aria-checked={partyType === pt}
                            className={`fs-seg-btn ${partyType === pt ? 'is-active' : ''}`}
                            onClick={() => { setPartyType(pt); setPartyId(''); setSearch(''); }}>
                            {t(`fieldSales.partyType.${pt}`)}
                        </button>
                    ))}
                </div>
                <label className="fs-field">
                    <span>{t('fieldSales.visit.search')}</span>
                    <input className="fs-input" value={search} onChange={e => setSearch(e.target.value)} placeholder={t('fieldSales.visit.searchPlaceholder')} />
                </label>
                <div className="fs-pick" role="listbox" aria-label={t('fieldSales.visit.whom')}>
                    {filtered.length === 0 && <p className="fs-empty">{partyType === 'lead' ? t('fieldSales.visit.noLeads') : t('fieldSales.visit.noCustomers')}</p>}
                    {filtered.map(o => (
                        <button key={o.id} type="button" role="option" aria-selected={partyId === o.id}
                            className={`fs-pick-item ${partyId === o.id ? 'is-active' : ''}`} onClick={() => setPartyId(o.id)}>
                            <span className="fs-strong">{o.name}</span>
                            {o.meta && <span className="fs-muted">{o.meta}</span>}
                        </button>
                    ))}
                </div>
                <div className="fs-grid2">
                    <label className="fs-field">
                        <span>{t('fieldSales.visit.purpose')}</span>
                        <select className="fs-input" value={purpose} onChange={e => setPurpose(e.target.value as VisitPurpose)}>
                            {VISIT_PURPOSES.map(p => <option key={p} value={p}>{t(`fieldSales.purpose.${p}`)}</option>)}
                        </select>
                    </label>
                    {partyType === 'lead' && (
                        <label className="fs-field">
                            <span>{t('fieldSales.leads.status')}</span>
                            <select className="fs-input" value={leadStatus} onChange={e => setLeadStatus(e.target.value as LeadStatus)}>
                                {LEAD_STATUSES.map(s => <option key={s} value={s}>{t(`fieldSales.leadStatus.${s}`)}</option>)}
                            </select>
                        </label>
                    )}
                    <label className="fs-field">
                        <span>{t('fieldSales.visit.orderValue')}</span>
                        <input className="fs-input" inputMode="decimal" value={orderValue} onChange={e => setOrderValue(e.target.value)} placeholder="0" />
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.visit.collectedAmount')}</span>
                        <input className="fs-input" inputMode="decimal" value={collected} onChange={e => setCollected(e.target.value)} placeholder="0" />
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.visit.followUp')}</span>
                        <input className="fs-input" type="date" value={followUp} min={istDateKey()} onChange={e => setFollowUp(e.target.value)} />
                    </label>
                </div>
                <label className="fs-field">
                    <span>{t('fieldSales.visit.notes')}</span>
                    <textarea className="fs-input" rows={3} maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} />
                </label>
                <button type="submit" className="btn btn-primary" disabled={!selected || saving}>
                    {saving ? <Loader2 size={16} className="fs-spin" /> : <MapPin size={16} />} {t('fieldSales.visit.save')}
                </button>
            </form>
        </Modal>
    );
}

function toAmount(s: string): number | null {
    const n = Number(s.replace(/,/g, ''));
    return s.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function LeadModal({ me, onClose, onError }: { me: Actor; onClose: () => void; onError: (e: unknown) => void }) {
    const { t } = useTranslation();
    const { tenantId } = useAuth();
    const { showToast } = useToast();
    const [form, setForm] = useState<LeadInput>({ name: '', contactPerson: '', phone: '', area: '', status: 'new', notes: '' });
    const [saving, setSaving] = useState(false);
    const set = (k: keyof LeadInput) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: e.target.value }));

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!tenantId || !form.name.trim()) return;
        setSaving(true);
        try {
            const fix = await getCurrentFix(6000);
            await createLead(db, tenantId, me, form, fix);
            showToast(t('fieldSales.leads.saved'), 'success');
            onClose();
        } catch (err) { onError(err); } finally { setSaving(false); }
    };

    return (
        <Modal title={t('fieldSales.leads.add')} onClose={onClose}>
            <form className="fs-form" onSubmit={submit}>
                <label className="fs-field">
                    <span>{t('fieldSales.leads.name')} *</span>
                    <input className="fs-input" required maxLength={120} value={form.name} onChange={set('name')} />
                </label>
                <div className="fs-grid2">
                    <label className="fs-field">
                        <span>{t('fieldSales.leads.contact')}</span>
                        <input className="fs-input" maxLength={80} value={form.contactPerson} onChange={set('contactPerson')} />
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.leads.phone')}</span>
                        <input className="fs-input" type="tel" maxLength={15} value={form.phone} onChange={set('phone')} />
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.leads.area')}</span>
                        <input className="fs-input" maxLength={80} value={form.area} onChange={set('area')} />
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.leads.status')}</span>
                        <select className="fs-input" value={form.status} onChange={set('status')}>
                            {LEAD_STATUSES.map(s => <option key={s} value={s}>{t(`fieldSales.leadStatus.${s}`)}</option>)}
                        </select>
                    </label>
                </div>
                <label className="fs-field">
                    <span>{t('fieldSales.visit.notes')}</span>
                    <textarea className="fs-input" rows={3} maxLength={1000} value={form.notes} onChange={set('notes')} />
                </label>
                <button type="submit" className="btn btn-primary" disabled={!form.name.trim() || saving}>
                    {saving ? <Loader2 size={16} className="fs-spin" /> : <Plus size={16} />} {t('fieldSales.leads.save')}
                </button>
            </form>
        </Modal>
    );
}

function AttendanceTab({ me, rows, from, to, onError }: {
    me: Actor; rows: SalesAttendance[]; from: string; to: string; onError: (e: unknown) => void;
}) {
    const { t } = useTranslation();
    const { tenantId } = useAuth();
    const byDay = new Map(rows.map(r => [r.dateKey, r]));
    const days = dateKeysBetween(from, to).reverse();
    const count = (s: AttendanceStatus) => rows.filter(r => r.status === s).length;
    return (
        <section className="fs-stack">
            <div className="fs-kpis">
                <Kpi label={t('fieldSales.attendance.present')} value={count('present')} />
                <Kpi label={t('fieldSales.attendance.half_day')} value={count('half_day')} />
                <Kpi label={t('fieldSales.attendance.leave')} value={count('leave')} />
            </div>
            <div className="fs-card">
                <h2 className="fs-h2">{t('fieldSales.attendance.title')}</h2>
                <p className="fs-hint">{t('fieldSales.attendance.hint')}</p>
                <ul className="fs-days">
                    {days.map(d => {
                        const row = byDay.get(d);
                        return (
                            <li key={d} className="fs-day-row">
                                <span>{fmtDateKey(d)}</span>
                                <select
                                    className={`fs-input fs-input--sm fs-att fs-att--${row?.status ?? 'none'}`}
                                    value={row?.status ?? ''}
                                    aria-label={t('fieldSales.attendance.title')}
                                    onChange={e => tenantId && e.target.value &&
                                        markAttendance(db, tenantId, me, d, e.target.value as AttendanceStatus).catch(onError)}
                                >
                                    <option value="" disabled>{t('fieldSales.attendance.unmarked')}</option>
                                    {ATTENDANCE_STATUSES.map(s => <option key={s} value={s}>{t(`fieldSales.attendance.${s}`)}</option>)}
                                </select>
                            </li>
                        );
                    })}
                </ul>
            </div>
        </section>
    );
}

function ExpensesTab({ me, rows, onError }: { me: Actor; rows: SalesExpense[]; onError: (e: unknown) => void }) {
    const { t } = useTranslation();
    const { tenantId } = useAuth();
    const { showToast } = useToast();
    const [dateKey, setDateKey] = useState(istDateKey());
    const [category, setCategory] = useState<ExpenseCategory>('travel');
    const [amount, setAmount] = useState('');
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        const value = toAmount(amount);
        if (!tenantId || !value) return;
        setSaving(true);
        try {
            await fileExpense(db, tenantId, me, { dateKey, category, amount: value, note });
            setAmount(''); setNote('');
            showToast(t('fieldSales.expenses.saved'), 'success');
        } catch (err) { onError(err); } finally { setSaving(false); }
    };

    const total = (s: SalesExpense['status']) => sum(rows.filter(r => r.status === s).map(r => r.amount));

    return (
        <section className="fs-stack">
            <div className="fs-kpis">
                <Kpi label={t('fieldSales.expenses.pending')} value={fmtINR(total('pending'))} />
                <Kpi label={t('fieldSales.expenses.approved')} value={fmtINR(total('approved'))} />
                <Kpi label={t('fieldSales.expenses.rejected')} value={fmtINR(total('rejected'))} />
            </div>
            <form className="fs-card fs-form" onSubmit={submit}>
                <h2 className="fs-h2">{t('fieldSales.expenses.add')}</h2>
                <div className="fs-grid2">
                    <label className="fs-field">
                        <span>{t('fieldSales.expenses.date')}</span>
                        <input className="fs-input" type="date" max={istDateKey()} value={dateKey} onChange={e => setDateKey(e.target.value)} required />
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.expenses.category')}</span>
                        <select className="fs-input" value={category} onChange={e => setCategory(e.target.value as ExpenseCategory)}>
                            {EXPENSE_CATEGORIES.map(c => <option key={c} value={c}>{t(`fieldSales.expenseCategory.${c}`)}</option>)}
                        </select>
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.expenses.amount')} *</span>
                        <input className="fs-input" inputMode="decimal" required value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" />
                    </label>
                    <label className="fs-field">
                        <span>{t('fieldSales.expenses.note')}</span>
                        <input className="fs-input" maxLength={300} value={note} onChange={e => setNote(e.target.value)} />
                    </label>
                </div>
                <button type="submit" className="btn btn-primary" disabled={!toAmount(amount) || saving}>
                    {saving ? <Loader2 size={16} className="fs-spin" /> : <Plus size={16} />} {t('fieldSales.expenses.submit')}
                </button>
            </form>
            <div className="fs-list">
                {rows.length === 0 && <p className="fs-empty">{t('fieldSales.expenses.empty')}</p>}
                {rows.map(x => (
                    <div key={x.id} className="fs-card fs-lead">
                        <div>
                            <div className="fs-strong">{fmtINR(x.amount)} · {t(`fieldSales.expenseCategory.${x.category}`)}</div>
                            <div className="fs-muted">{fmtDateKey(x.dateKey)}{x.note && <> · {x.note}</>}</div>
                            {x.reviewNote && <div className="fs-note">{x.reviewNote}</div>}
                        </div>
                        <div className="fs-lead-side">
                            <span className={`fs-chip fs-chip--${x.status}`}>{t(`fieldSales.expenses.${x.status}`)}</span>
                            {x.status === 'pending' && (
                                <button type="button" className="fs-icon-btn" aria-label={t('fieldSales.common.delete')} title={t('fieldSales.common.delete')}
                                    onClick={() => tenantId && window.confirm(t('fieldSales.expenses.confirmDelete')) &&
                                        deleteDoc(getTenantDoc(db, tenantId, FS_COLLECTIONS.expenses, x.id)).catch(onError)}>
                                    <Trash2 size={15} />
                                </button>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </section>
    );
}
