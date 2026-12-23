// Field sales: day sessions, visits, leads, attendance and expense claims.
//
// Every document is tenant-scoped (getTenantCollection) and carries
// salesExecutiveId, the rep's uid. firestore.rules lets a rep read and write
// only their own documents inside their own tenant, and lets the tenant's
// admins/analysts see the whole team (tests/rules/fieldSales.rules-test.ts).
// So every rep-side query below MUST filter on salesExecutiveId == uid, or the
// rules reject the whole query.
//
// Date keys are IST calendar days ('YYYY-MM-DD'): a rep in India working past
// UTC midnight must still land on the same day.
import {
    addDoc, arrayUnion, doc, increment, onSnapshot, query, serverTimestamp,
    updateDoc, where, writeBatch, type Firestore, type QueryConstraint, type Timestamp,
    type Unsubscribe, getDocs, collection,
} from 'firebase/firestore';
import { getTenantCollection, getTenantDoc } from '../utils/tenantPath';

// ── Collections ──────────────────────────────────────────────────────────────
export const FS_COLLECTIONS = {
    sessions: 'salesDaySessions',
    visits: 'salesVisits',
    leads: 'salesLeads',
    attendance: 'salesAttendance',
    expenses: 'salesExpenses',
} as const;

// ── Types ────────────────────────────────────────────────────────────────────
export interface GeoFix {
    lat: number;
    lng: number;
    accuracy: number | null;
}

export interface TrackPoint {
    lat: number;
    lng: number;
    at: number; // epoch ms
}

export interface DaySession {
    id: string;
    salesExecutiveId: string;
    salesExecutiveName: string;
    dateKey: string;
    status: 'open' | 'closed';
    startedAt: Timestamp | null;
    startLocation: GeoFix | null;
    endedAt?: Timestamp | null;
    endLocation?: GeoFix | null;
    trackPoints?: TrackPoint[];
    distanceKm?: number | null;
    visitCount?: number;
}

export type PartyType = 'customer' | 'lead';

export const VISIT_PURPOSES = ['new_pitch', 'follow_up', 'order', 'collection', 'complaint', 'other'] as const;
export type VisitPurpose = typeof VISIT_PURPOSES[number];

export const LEAD_STATUSES = ['new', 'interested', 'negotiating', 'won', 'lost', 'not_interested'] as const;
export type LeadStatus = typeof LEAD_STATUSES[number];

export interface SalesVisit {
    id: string;
    salesExecutiveId: string;
    salesExecutiveName: string;
    sessionId: string | null;
    dateKey: string;
    partyType: PartyType;
    partyId: string | null;
    partyName: string;
    purpose: VisitPurpose;
    leadStatus: LeadStatus | null;
    orderValue: number | null;
    collectedAmount: number | null;
    notes: string;
    followUpDate: string | null;
    location: GeoFix | null;
    visitedAt: Timestamp | null;
}

export interface SalesLead {
    id: string;
    salesExecutiveId: string;
    salesExecutiveName: string;
    name: string;
    contactPerson: string;
    phone: string;
    area: string;
    status: LeadStatus;
    notes: string;
    active: boolean;
    location: GeoFix | null;
    lastVisitAt?: Timestamp | null;
    createdAt: Timestamp | null;
    updatedAt?: Timestamp | null;
}

export const ATTENDANCE_STATUSES = ['present', 'half_day', 'leave', 'week_off', 'holiday'] as const;
export type AttendanceStatus = typeof ATTENDANCE_STATUSES[number];

export interface SalesAttendance {
    id: string;
    salesExecutiveId: string;
    salesExecutiveName: string;
    dateKey: string;
    status: AttendanceStatus;
    note: string;
}

export const EXPENSE_CATEGORIES = ['travel', 'fuel', 'food', 'lodging', 'toll', 'mobile', 'other'] as const;
export type ExpenseCategory = typeof EXPENSE_CATEGORIES[number];
export type ExpenseStatus = 'pending' | 'approved' | 'rejected';

export interface SalesExpense {
    id: string;
    salesExecutiveId: string;
    salesExecutiveName: string;
    dateKey: string;
    category: ExpenseCategory;
    amount: number;
    note: string;
    status: ExpenseStatus;
    reviewedBy?: string | null;
    reviewedAt?: Timestamp | null;
    reviewNote?: string | null;
    createdAt: Timestamp | null;
}

export interface Rep {
    uid: string;
    name: string;
}

// ── Dates (IST) ──────────────────────────────────────────────────────────────
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' for the IST calendar day containing `d`. */
export function istDateKey(d: Date = new Date()): string {
    return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** IST date key `days` days before today (0 = today). */
export function istDaysAgo(days: number): string {
    return istDateKey(new Date(Date.now() - days * 86_400_000));
}

/** First day of the IST month containing `d`. */
export function istMonthStart(d: Date = new Date()): string {
    return istDateKey(d).slice(0, 8) + '01';
}

/** Every date key from `from` to `to` inclusive (both 'YYYY-MM-DD'). */
export function dateKeysBetween(from: string, to: string): string[] {
    const out: string[] = [];
    const cur = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    while (cur <= end && out.length < 400) {
        out.push(cur.toISOString().slice(0, 10));
        cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return out;
}

// ── Location ─────────────────────────────────────────────────────────────────
/**
 * One GPS fix from the browser, or null when location is unavailable, denied or
 * slow. Field work must never block on GPS: a visit without a fix is still a visit.
 */
export function getCurrentFix(timeoutMs = 12_000): Promise<GeoFix | null> {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null);
    return new Promise(resolve => {
        navigator.geolocation.getCurrentPosition(
            pos => resolve({
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                accuracy: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
            }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
        );
    });
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
    const R = 6371;
    const rad = (x: number) => (x * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Straight-line distance along the recorded points, in time order. It
 * under-counts road distance and does not reconstruct travel between points
 * (no fix, app closed). Jumps under 30 m are GPS jitter and are dropped.
 */
export function pathDistanceKm(points: { lat: number; lng: number }[]): number {
    let total = 0;
    for (let i = 1; i < points.length; i++) {
        const step = haversineKm(points[i - 1], points[i]);
        if (step >= 0.03) total += step;
    }
    return Math.round(total * 10) / 10;
}

/** Google Maps URLs accept at most 9 waypoints between origin and destination. */
const MAX_WAYPOINTS = 9;

/** A Google Maps directions link through the day's points. */
export function mapsRouteUrl(points: { lat: number; lng: number }[]): string | null {
    if (points.length === 0) return null;
    const fmt = (p: { lat: number; lng: number }) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
    if (points.length === 1) return `https://www.google.com/maps/search/?api=1&query=${fmt(points[0])}`;
    const origin = points[0];
    const destination = points[points.length - 1];
    const middle = points.slice(1, -1);
    // Keep evenly spaced waypoints when there are more than Maps accepts.
    const step = Math.max(1, Math.ceil(middle.length / MAX_WAYPOINTS));
    const waypoints = middle.filter((_, i) => i % step === 0).slice(0, MAX_WAYPOINTS);
    const params = new URLSearchParams({ api: '1', origin: fmt(origin), destination: fmt(destination), travelmode: 'driving' });
    if (waypoints.length) params.set('waypoints', waypoints.map(fmt).join('|'));
    return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Points of a day in time order: start, tracked points and visits, end.
 *
 * logVisit stores a visit's fix twice: on the visit (server clock) and as a
 * route point (phone clock). Only the route point is used here, because with a
 * wrong phone clock the two copies would sort apart and the same leg would be
 * counted again. Start and end stay first and last for the same reason.
 */
export function sessionPath(session: DaySession, visits: SalesVisit[]): { lat: number; lng: number; at: number }[] {
    type Point = { lat: number; lng: number; at: number };
    const ms = (t: Timestamp | null | undefined) => (t ? t.toMillis() : 0);
    const spot = (p: { lat: number; lng: number }) => `${p.lat},${p.lng}`;
    const route: Point[] = [...(session.trackPoints ?? [])];
    const tracked = new Set(route.map(spot));
    for (const v of visits) {
        if (v.location && v.sessionId === session.id && !tracked.has(spot(v.location))) {
            route.push({ ...v.location, at: ms(v.visitedAt) });
        }
    }
    route.sort((a, b) => a.at - b.at);
    return [
        ...(session.startLocation ? [{ ...session.startLocation, at: ms(session.startedAt) }] : []),
        ...route,
        ...(session.endLocation ? [{ ...session.endLocation, at: ms(session.endedAt) || Number.MAX_SAFE_INTEGER }] : []),
    ];
}

// ── Subscriptions ────────────────────────────────────────────────────────────
type Coll = typeof FS_COLLECTIONS[keyof typeof FS_COLLECTIONS];

function listen<T>(
    db: Firestore, tenantId: string, coll: Coll, constraints: QueryConstraint[],
    onData: (rows: T[]) => void, onError: (e: Error) => void,
): Unsubscribe {
    const q = query(getTenantCollection(db, tenantId, coll), ...constraints);
    return onSnapshot(
        q,
        snap => onData(snap.docs.map(d => ({ id: d.id, ...d.data() }) as T)),
        err => onError(err),
    );
}

/** Every 'YYYY-MM' month touched by [fromKey, toKey] (at most 24). */
export function monthKeysBetween(fromKey: string, toKey: string): string[] {
    const out: string[] = [];
    let [y, m] = fromKey.slice(0, 7).split('-').map(Number);
    const end = toKey.slice(0, 7);
    while (out.length < 24) {
        const key = `${y}-${String(m).padStart(2, '0')}`;
        out.push(key);
        if (key >= end) break;
        m += 1;
        if (m > 12) { m = 1; y += 1; }
    }
    return out;
}

// Queries use equality / `in` filters only (salesExecutiveId, monthKey), which
// Firestore serves from its automatic single-field indexes, so this module needs
// no composite indexes to be deployed. Ranges and ordering finish on the client.
function inRangeNewestFirst<T extends { dateKey: string }>(rows: T[], fromKey: string, toKey: string): T[] {
    return rows
        .filter(r => r.dateKey >= fromKey && r.dateKey <= toKey)
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
}

/**
 * A rep's own records with dateKey in [fromKey, toKey], newest first.
 * The salesExecutiveId filter is what the rules require for a rep.
 */
export function subscribeOwn<T extends { dateKey: string }>(
    db: Firestore, tenantId: string, coll: Coll, uid: string, fromKey: string, toKey: string,
    onData: (rows: T[]) => void, onError: (e: Error) => void,
): Unsubscribe {
    return listen<T>(db, tenantId, coll, [
        where('salesExecutiveId', '==', uid),
        where('monthKey', 'in', monthKeysBetween(fromKey, toKey)),
    ], rows => onData(inRangeNewestFirst(rows, fromKey, toKey)), onError);
}

/** A rep's own leads (all of them; sorted on the client to avoid an index). */
export function subscribeOwnLeads(
    db: Firestore, tenantId: string, uid: string,
    onData: (rows: SalesLead[]) => void, onError: (e: Error) => void,
): Unsubscribe {
    return listen<SalesLead>(db, tenantId, FS_COLLECTIONS.leads, [where('salesExecutiveId', '==', uid)],
        rows => onData(rows.sort((a, b) => a.name.localeCompare(b.name))), onError);
}

/** Manager view: the whole team (or one rep) between two date keys. */
export function subscribeTeam<T extends { dateKey: string }>(
    db: Firestore, tenantId: string, coll: Coll, fromKey: string, toKey: string, repId: string | null,
    onData: (rows: T[]) => void, onError: (e: Error) => void,
): Unsubscribe {
    const c: QueryConstraint[] = [];
    if (repId) c.push(where('salesExecutiveId', '==', repId));
    c.push(where('monthKey', 'in', monthKeysBetween(fromKey, toKey)));
    return listen<T>(db, tenantId, coll, c, rows => onData(inRangeNewestFirst(rows, fromKey, toKey)), onError);
}

/** Manager view: every lead of the team (or one rep). */
export function subscribeTeamLeads(
    db: Firestore, tenantId: string, repId: string | null,
    onData: (rows: SalesLead[]) => void, onError: (e: Error) => void,
): Unsubscribe {
    const c: QueryConstraint[] = repId ? [where('salesExecutiveId', '==', repId)] : [];
    return listen<SalesLead>(db, tenantId, FS_COLLECTIONS.leads, c,
        rows => onData(rows.sort((a, b) => a.name.localeCompare(b.name))), onError);
}

/** Sales users of this tenant (users is a root collection, filtered by tenant). */
export async function fetchReps(db: Firestore, tenantId: string): Promise<Rep[]> {
    const snap = await getDocs(query(collection(db, 'users'),
        where('tenantId', '==', tenantId), where('role', '==', 'sales')));
    return snap.docs
        .map(d => {
            const data = d.data() as { name?: string; displayName?: string; email?: string; username?: string };
            return { uid: d.id, name: data.name || data.displayName || data.username || data.email || d.id };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
}

// ── Rep actions ──────────────────────────────────────────────────────────────
export interface Actor {
    uid: string;
    name: string;
}

/** Start the day: opens a session and marks the day present, in one batch. */
export async function startDay(db: Firestore, tenantId: string, me: Actor, fix: GeoFix | null): Promise<string> {
    const dateKey = istDateKey();
    const batch = writeBatch(db);
    const sessionRef = doc(getTenantCollection(db, tenantId, FS_COLLECTIONS.sessions));
    batch.set(sessionRef, {
        salesExecutiveId: me.uid,
        salesExecutiveName: me.name,
        dateKey,
        monthKey: dateKey.slice(0, 7),
        status: 'open',
        startedAt: serverTimestamp(),
        startLocation: fix,
        trackPoints: [],
        visitCount: 0,
        distanceKm: null,
    });
    batch.set(getTenantDoc(db, tenantId, FS_COLLECTIONS.attendance, `${me.uid}_${dateKey}`), {
        salesExecutiveId: me.uid,
        salesExecutiveName: me.name,
        dateKey,
        monthKey: dateKey.slice(0, 7),
        status: 'present',
        note: '',
        updatedAt: serverTimestamp(),
    }, { merge: true });
    await batch.commit();
    return sessionRef.id;
}

/** Record one route point on an open day (best effort, while the page is open). */
export async function addTrackPoint(db: Firestore, tenantId: string, sessionId: string, fix: GeoFix): Promise<void> {
    const point: TrackPoint = { lat: fix.lat, lng: fix.lng, at: Date.now() };
    await updateDoc(getTenantDoc(db, tenantId, FS_COLLECTIONS.sessions, sessionId), {
        trackPoints: arrayUnion(point),
    });
}

/** Days before `today` the rep never ended, newest first. */
export function unendedSessions(sessions: DaySession[], today: string): DaySession[] {
    return sessions.filter(s => s.status === 'open' && s.dateKey < today);
}

/**
 * Close an earlier day that was never ended. The real end time and place are
 * unknown, so both stay empty rather than recording today's.
 */
export async function closeForgottenDay(
    db: Firestore, tenantId: string, session: DaySession, visits: SalesVisit[],
): Promise<void> {
    await updateDoc(getTenantDoc(db, tenantId, FS_COLLECTIONS.sessions, session.id), {
        status: 'closed',
        endedAt: null,
        endLocation: null,
        distanceKm: pathDistanceKm(sessionPath({ ...session, endLocation: null, endedAt: null }, visits)),
    });
}

/** End the day: closes the session and stores the distance along its points. */
export async function endDay(
    db: Firestore, tenantId: string, session: DaySession, visits: SalesVisit[], fix: GeoFix | null,
): Promise<number> {
    const path = sessionPath({ ...session, endLocation: fix, endedAt: null }, visits);
    const distanceKm = pathDistanceKm(path);
    await updateDoc(getTenantDoc(db, tenantId, FS_COLLECTIONS.sessions, session.id), {
        status: 'closed',
        endedAt: serverTimestamp(),
        endLocation: fix,
        distanceKm,
    });
    return distanceKm;
}

export interface VisitInput {
    partyType: PartyType;
    partyId: string | null;
    partyName: string;
    purpose: VisitPurpose;
    leadStatus: LeadStatus | null;
    orderValue: number | null;
    collectedAmount: number | null;
    notes: string;
    followUpDate: string | null;
}

/**
 * Log a visit. One batch: the visit, the open day's visit count and route
 * point, and, for a lead, its new status.
 */
export async function logVisit(
    db: Firestore, tenantId: string, me: Actor, session: DaySession | null, input: VisitInput, fix: GeoFix | null,
): Promise<void> {
    const batch = writeBatch(db);
    const visitRef = doc(getTenantCollection(db, tenantId, FS_COLLECTIONS.visits));
    batch.set(visitRef, {
        salesExecutiveId: me.uid,
        salesExecutiveName: me.name,
        sessionId: session?.id ?? null,
        dateKey: istDateKey(),
        monthKey: istDateKey().slice(0, 7),
        ...input,
        partyName: input.partyName.trim(),
        notes: input.notes.trim(),
        location: fix,
        visitedAt: serverTimestamp(),
    });
    if (session && session.status === 'open') {
        batch.update(getTenantDoc(db, tenantId, FS_COLLECTIONS.sessions, session.id), {
            visitCount: increment(1),
            ...(fix ? { trackPoints: arrayUnion({ lat: fix.lat, lng: fix.lng, at: Date.now() }) } : {}),
        });
    }
    if (input.partyType === 'lead' && input.partyId) {
        batch.update(getTenantDoc(db, tenantId, FS_COLLECTIONS.leads, input.partyId), {
            ...(input.leadStatus ? { status: input.leadStatus } : {}),
            lastVisitAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        });
    }
    await batch.commit();
}

export interface LeadInput {
    name: string;
    contactPerson: string;
    phone: string;
    area: string;
    status: LeadStatus;
    notes: string;
}

export async function createLead(
    db: Firestore, tenantId: string, owner: Actor, input: LeadInput, fix: GeoFix | null,
): Promise<void> {
    await addDoc(getTenantCollection(db, tenantId, FS_COLLECTIONS.leads), {
        salesExecutiveId: owner.uid,
        salesExecutiveName: owner.name,
        ...trimLead(input),
        active: true,
        location: fix,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
    });
}

export async function updateLead(
    db: Firestore, tenantId: string, leadId: string, changes: Partial<LeadInput> & { active?: boolean },
): Promise<void> {
    await updateDoc(getTenantDoc(db, tenantId, FS_COLLECTIONS.leads, leadId), {
        ...changes,
        updatedAt: serverTimestamp(),
    });
}

/** Manager: hand a lead to another rep of the same business. */
export async function reassignLead(db: Firestore, tenantId: string, leadId: string, to: Rep): Promise<void> {
    await updateDoc(getTenantDoc(db, tenantId, FS_COLLECTIONS.leads, leadId), {
        salesExecutiveId: to.uid,
        salesExecutiveName: to.name,
        updatedAt: serverTimestamp(),
    });
}

function trimLead(input: LeadInput): LeadInput {
    return {
        name: input.name.trim(),
        contactPerson: input.contactPerson.trim(),
        phone: input.phone.trim(),
        area: input.area.trim(),
        status: input.status,
        notes: input.notes.trim(),
    };
}

/** Mark (or correct) one day's attendance. Doc id is `${uid}_${dateKey}`. */
export async function markAttendance(
    db: Firestore, tenantId: string, rep: Actor, dateKey: string, status: AttendanceStatus, note = '',
): Promise<void> {
    const batch = writeBatch(db);
    batch.set(getTenantDoc(db, tenantId, FS_COLLECTIONS.attendance, `${rep.uid}_${dateKey}`), {
        salesExecutiveId: rep.uid,
        salesExecutiveName: rep.name,
        dateKey,
        monthKey: dateKey.slice(0, 7),
        status,
        note: note.trim(),
        updatedAt: serverTimestamp(),
    }, { merge: true });
    await batch.commit();
}

export interface ExpenseInput {
    dateKey: string;
    category: ExpenseCategory;
    amount: number;
    note: string;
}

export async function fileExpense(db: Firestore, tenantId: string, me: Actor, input: ExpenseInput): Promise<void> {
    await addDoc(getTenantCollection(db, tenantId, FS_COLLECTIONS.expenses), {
        salesExecutiveId: me.uid,
        salesExecutiveName: me.name,
        ...input,
        monthKey: input.dateKey.slice(0, 7),
        note: input.note.trim(),
        status: 'pending',
        createdAt: serverTimestamp(),
    });
}

/** Manager: approve or reject a claim. */
export async function reviewExpense(
    db: Firestore, tenantId: string, expenseId: string, status: 'approved' | 'rejected', reviewer: Actor, reviewNote = '',
): Promise<void> {
    await updateDoc(getTenantDoc(db, tenantId, FS_COLLECTIONS.expenses, expenseId), {
        status,
        reviewedBy: reviewer.uid,
        reviewedAt: serverTimestamp(),
        reviewNote: reviewNote.trim() || null,
    });
}

// ── CSV ──────────────────────────────────────────────────────────────────────
/** Download rows as a CSV file (Excel opens it; values are quoted). */
export function downloadCsv(filename: string, header: string[], rows: (string | number | null | undefined)[][]): void {
    const cell = (v: string | number | null | undefined) => {
        const s = v == null ? '' : String(v);
        // Guard against spreadsheet formula injection from free-text fields.
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function fmtTime(t: Timestamp | null | undefined): string {
    if (!t) return '—';
    return t.toDate().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}

export function fmtDateKey(key: string): string {
    const d = new Date(`${key}T00:00:00Z`);
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
