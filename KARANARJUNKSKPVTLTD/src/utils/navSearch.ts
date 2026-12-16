/**
 * Global page search — the data and matching behind the header search box.
 *
 * Only application navigation is searched; no business data, no Firestore.
 *
 *  • Top-level pages come from the navigation the user can already see (the
 *    drawer's permission-filtered lists and the top navbar's visible tabs), so
 *    the search never offers a page the menus hide.
 *  • In-page sections (/worklist#payments, /admin#audit-log, …) are listed in
 *    NAV_SECTIONS below with the same permission each page applies to its own
 *    tab bar. navSearch.test.ts fails if a page's tabs change without this list.
 *
 * Routes and guards are unchanged: picking a result is an ordinary navigation,
 * so ProtectedRoute and each page's useHashTab still decide what opens.
 */
import type { AppScreen, UserRole } from '../contexts/AuthContext';

// ─── In-page sections ─────────────────────────────────────────────────────────

export interface NavSection {
    /** Route of the page that owns the tab bar. */
    parent: string;
    /** Tab id — the URL hash the page's useHashTab reads. */
    hash: string;
    /** Label exactly as the page's tab bar shows it. */
    label: string;
    /** Leaf feature permission the page checks for this tab (useFeaturePermissions). */
    featurePerm?: string;
    /** Admin hub tabs are gated by role + screen instead (AdminHubPage.isTabAllowed). */
    adminGate?: { requireRole: UserRole[]; appScreen: AppScreen };
    /**
     * Standalone routes that render this same view. When the section is offered,
     * those menu entries fold into it (their labels stay searchable) so one view
     * never appears twice.
     */
    sameAs?: string[];
    /** Extra words people use for this section. */
    keywords?: string[];
}

export const NAV_SECTIONS: NavSection[] = [
    // /reports — ReportsPage
    { parent: '/reports', hash: 'stock',     label: 'Stock Report',     featurePerm: 'reports.stock.view' },
    { parent: '/reports', hash: 'sales',     label: 'Sales Report',     featurePerm: 'reports.sales.view' },
    { parent: '/reports', hash: 'financial', label: 'Financial Report', featurePerm: 'reports.financial.view' },
    { parent: '/reports', hash: 'gst',       label: 'GST Report',       featurePerm: 'reports.gst.view' },
    { parent: '/reports', hash: 'statement', label: 'Stock Statement',  featurePerm: 'reports.stock.view', keywords: ['Tax-wise stock', 'Supplier-wise stock'] },

    // /worklist — WorklistPage
    { parent: '/worklist', hash: 'partners',      label: 'Partners',          featurePerm: 'worklist.partners.view' },
    { parent: '/worklist', hash: 'invoices',      label: 'Invoices',          featurePerm: 'worklist.invoices.view', keywords: ['B2B Invoices'] },
    { parent: '/worklist', hash: 'payments',      label: 'Payments',          featurePerm: 'worklist.payments.view', keywords: ['All Payments'] },
    { parent: '/worklist', hash: 'reminders',     label: 'Payment Reminders', featurePerm: 'worklist.reminders.view', sameAs: ['/payment-reminders'] },
    { parent: '/worklist', hash: 'tracking',      label: 'Tracking Info',     featurePerm: 'worklist.tracking.view',  sameAs: ['/dispatch'] },
    { parent: '/worklist', hash: 'online-orders', label: 'Online Orders',     featurePerm: 'worklist.onlineOrders.view', sameAs: ['/online-orders'] },

    // /pos — POSPage
    { parent: '/pos', hash: 'billing',       label: 'POS Billing',    featurePerm: 'posBilling.billing.view',      sameAs: ['/pos'] },
    { parent: '/pos', hash: 'khata',         label: 'Khata (Udhari)', featurePerm: 'posBilling.khata.view',        sameAs: ['/digital-khata'] },
    { parent: '/pos', hash: 'customers',     label: 'Customers',      featurePerm: 'posBilling.customers.view',    sameAs: ['/customers'] },
    { parent: '/pos', hash: 'order-history', label: 'Order History',  featurePerm: 'posBilling.orderHistory.view', sameAs: ['/order-history'] },
    { parent: '/pos', hash: 'sales-returns', label: 'Sales Returns',  featurePerm: 'posBilling.salesReturns.view' },

    // /inventory — InventoryPage
    { parent: '/inventory', hash: 'products',       label: 'Product Master',    featurePerm: 'inventory.productMaster.view', sameAs: ['/rates'] },
    { parent: '/inventory', hash: 'batches',        label: 'Inventory Batches', featurePerm: 'inventory.registers.view',     sameAs: ['/inventory-batches'] },
    { parent: '/inventory', hash: 'stock-movement', label: 'Stock Movement',    featurePerm: 'inventory.stockMovements.view' },
    { parent: '/inventory', hash: 'transport',      label: 'Transport',         featurePerm: 'inventory.transfer.view',      sameAs: ['/manage-transport'] },

    // /supplier-ledger — SupplierLedgerPage
    { parent: '/supplier-ledger', hash: 'suppliers', label: 'Suppliers',         featurePerm: 'supplierLedger.suppliers.view' },
    { parent: '/supplier-ledger', hash: 'payments',  label: 'Invoices',          featurePerm: 'supplierLedger.payments.view' },
    { parent: '/supplier-ledger', hash: 'reminders', label: 'Payment Reminders', featurePerm: 'supplierLedger.reminders.view' },
    { parent: '/supplier-ledger', hash: 'reports',   label: 'Reports',           featurePerm: 'supplierLedger.reports.view' },

    // /admin — AdminHubPage
    { parent: '/admin', hash: 'manage-users',        label: 'Manage Users',        adminGate: { requireRole: ['admin'], appScreen: 'admin' } },
    { parent: '/admin', hash: 'audit-log',           label: 'Audit Log',           adminGate: { requireRole: ['admin'], appScreen: 'audit_log' } },
    { parent: '/admin', hash: 'team-performance',    label: 'Team Performance',    adminGate: { requireRole: ['admin'], appScreen: 'admin' } },
    { parent: '/admin', hash: 'sales-target',        label: 'Sales Target',        adminGate: { requireRole: ['admin'], appScreen: 'admin' } },
    { parent: '/admin', hash: 'data-security',       label: 'Data Security',       adminGate: { requireRole: ['admin'], appScreen: 'admin' } },
    { parent: '/admin', hash: 'feature-permissions', label: 'Feature Permissions', adminGate: { requireRole: ['admin'], appScreen: 'admin' } },
    { parent: '/admin', hash: 'manage-retailers',    label: 'Manage Retailers',    adminGate: { requireRole: ['admin', 'analyst'], appScreen: 'manage_retailers' } },
    { parent: '/admin', hash: 'invoice-branding',    label: 'Invoice Settings',    adminGate: { requireRole: ['admin', 'analyst'], appScreen: 'invoice_settings' } },
    { parent: '/admin', hash: 'manage-store',        label: 'Manage Store',        adminGate: { requireRole: ['admin', 'analyst'], appScreen: 'manage_store' } },
    { parent: '/admin', hash: 'manufacturers',       label: 'Manufacturers',       adminGate: { requireRole: ['admin', 'analyst'], appScreen: 'manufacturers' } },
    { parent: '/admin', hash: 'invoice-templates',   label: 'Invoice Templates',   adminGate: { requireRole: ['admin', 'analyst'], appScreen: 'invoice_templates' } },
    { parent: '/admin', hash: 'schema-builder',      label: 'UI Layout Builder',   adminGate: { requireRole: ['admin', 'analyst'], appScreen: 'schema_builder' } },
];

// ─── Building the list a user can search ──────────────────────────────────────

/** A page as a menu shows it: route + the label on screen. */
export interface NavPage { path: string; label: string }

export interface NavEntry {
    /** Destination passed to navigate(): a path, or path#tab for an in-page section. */
    to: string;
    label: string;
    /** Name of the page that owns this section (shown as secondary text). */
    parentLabel?: string;
    /** Other names that should find this entry (other menu labels, keywords). */
    aliases: string[];
    kind: 'page' | 'section';
}

export interface SectionAccess {
    /** useFeaturePermissions() checker. */
    can: (featurePerm: string) => boolean;
    userRole: string | null;
    hasPlanScreen: (screen: AppScreen) => boolean;
    /** Role → screen grants (AuthContext.permissions). */
    permissions: Record<string, Partial<Record<string, boolean>> | undefined>;
}

/** Same rule as AdminHubPage.isTabAllowed. */
function adminTabAllowed(gate: NonNullable<NavSection['adminGate']>, a: SectionAccess): boolean {
    if (!a.userRole) return false;
    if (!a.hasPlanScreen(gate.appScreen)) return false;
    if (a.userRole === 'admin') return true;
    return gate.requireRole.includes(a.userRole) || a.permissions[a.userRole]?.[gate.appScreen] === true;
}

export function sectionAllowed(s: NavSection, a: SectionAccess): boolean {
    if (s.adminGate) return adminTabAllowed(s.adminGate, a);
    return s.featurePerm ? a.can(s.featurePerm) : true;
}

/** Leading emoji/symbols in menu labels ("⭐ Upgrade Plan") are decoration, not text. */
export const cleanLabel = (label: string) => label.replace(/^[^\p{L}\p{N}]+/u, '').trim();

/**
 * Merges the visible menu pages (any order, may repeat across menus) with the
 * in-page sections the user may open, one entry per destination.
 */
export function buildNavEntries(pages: NavPage[], access: SectionAccess, sections: NavSection[] = NAV_SECTIONS): NavEntry[] {
    const byPath = new Map<string, NavEntry>();
    for (const p of pages) {
        const label = cleanLabel(p.label);
        if (!label) continue;
        const existing = byPath.get(p.path);
        if (!existing) byPath.set(p.path, { to: p.path, label, aliases: [], kind: 'page' });
        else if (existing.label.toLowerCase() !== label.toLowerCase() && !existing.aliases.includes(label)) existing.aliases.push(label);
    }

    const sectionEntries: NavEntry[] = [];
    const folded = new Set<string>();
    for (const s of sections) {
        // A section is offered only under a page the user can already see.
        const parent = byPath.get(s.parent);
        if (!parent || !sectionAllowed(s, access)) continue;
        const aliases = [...(s.keywords ?? [])];
        for (const path of s.sameAs ?? []) {
            const same = byPath.get(path);
            if (!same) continue;
            folded.add(path);
            for (const name of [same.label, ...same.aliases]) {
                if (name.toLowerCase() !== s.label.toLowerCase() && !aliases.includes(name)) aliases.push(name);
            }
        }
        sectionEntries.push({
            to: `${s.parent}#${s.hash}`,
            label: s.label,
            parentLabel: parent.label.toLowerCase() === s.label.toLowerCase() ? undefined : parent.label,
            aliases,
            kind: 'section',
        });
    }

    // A folded page is represented by its section (/pos → POS Billing tab, which
    // keeps the page's name); sibling sections still show it as their parent.
    return [...[...byPath.values()].filter(e => !folded.has(e.to)), ...sectionEntries];
}

// ─── Matching & ranking ───────────────────────────────────────────────────────

const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();

/** Optimal-string-alignment distance (insert, delete, substitute, swap neighbours), capped. */
function editDistance(a: string, b: string, max: number): number {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        let rowMin = Infinity;
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
            rowMin = Math.min(rowMin, d[i][j]);
        }
        if (rowMin > max) return max + 1;
    }
    return d[a.length][b.length];
}

/** Typos allowed for a query word of this length: none below 4 letters, then 1, then 2 from 7. */
const typoBudget = (len: number) => (len >= 7 ? 2 : len >= 4 ? 1 : 0);

/** Can `q` be split into pieces that start consecutive words, in order? ("payrem" → Payment Reminders) */
function matchesWordStarts(q: string, words: string[]): boolean {
    const go = (qi: number, wi: number): boolean => {
        if (qi === q.length) return true;
        for (let w = wi; w < words.length; w++) {
            const word = words[w];
            for (let n = Math.min(word.length, q.length - qi); n >= 1; n--) {
                if (q.startsWith(word.slice(0, n), qi) && go(qi + n, w + 1)) return true;
            }
        }
        return false;
    };
    return go(0, 0);
}

/** Score of one text against the query; 0 = no match. Higher is better. */
export function scoreText(query: string, text: string): number {
    const q = normalize(query);
    const full = normalize(text);
    if (!q || !full) return 0;
    if (full === q) return 1000;
    if (full.startsWith(q)) return 900 - Math.min(80, (full.length - q.length) * 2);

    const tokens = q.split(' ');
    const words = full.split(' ');
    let prefixHits = 0, typos = 0, firstWordBonus = 0, positionPenalty = 0;
    for (const t of tokens) {
        // Best kind of hit for this word of the query: 3 prefix, 2 inside a word, 1 typo.
        let best = 0, bestDist = Infinity, bestIndex = 0;
        const budget = typoBudget(t.length);
        for (let i = 0; i < words.length && best < 3; i++) {
            const w = words[i];
            if (w.startsWith(t)) { best = 3; bestIndex = i; }
            else if (best < 2 && t.length >= 3 && w.includes(t)) { best = 2; bestIndex = i; }
            else if (best < 2 && budget) {
                const dist = Math.min(editDistance(t, w, budget), editDistance(t, w.slice(0, t.length), budget));
                if (dist <= budget && dist < bestDist) { best = 1; bestDist = dist; bestIndex = i; }
            }
        }
        if (best === 0) {
            // Last resort for the whole query: initials-style ("sl", "payrem").
            return tokens.length === 1 && q.length >= 2 && matchesWordStarts(q, words) ? 450 : 0;
        }
        if (best === 3) prefixHits++;
        else if (best === 1) typos += bestDist;
        if (bestIndex === 0 && t === tokens[0]) firstWordBonus = 30;
        positionPenalty += bestIndex * 3;
    }
    if (prefixHits === tokens.length) return 700 + firstWordBonus - Math.min(60, positionPenalty);
    if (typos === 0) return 500 + firstWordBonus - Math.min(60, positionPenalty);
    return Math.max(1, 300 - typos * 40 - Math.min(60, positionPenalty));
}

export interface RankedEntry {
    entry: NavEntry;
    score: number;
    /** The alias that matched, when it scored better than the label. */
    matchedAlias?: string;
}

/** Ranks entries for a query; best first. Empty query → no results. */
export function searchNav(query: string, entries: NavEntry[], limit = 20): RankedEntry[] {
    if (!normalize(query)) return [];
    const ranked: (RankedEntry & { order: number })[] = [];
    entries.forEach((entry, order) => {
        const labelScore = scoreText(query, entry.label);
        let best = labelScore, matchedAlias: string | undefined;
        for (const alias of entry.aliases) {
            const s = scoreText(query, alias) - 60;
            if (s > best) { best = s; matchedAlias = alias; }
        }
        // Parent + label lets "worklist pay" or "supplier invoices" find a section.
        if (entry.parentLabel) {
            const s = scoreText(query, `${entry.parentLabel} ${entry.label}`) - 150;
            if (s > best) { best = s; matchedAlias = undefined; }
        }
        if (best > 0) ranked.push({ entry, score: best, matchedAlias, order });
    });
    ranked.sort((a, b) =>
        b.score - a.score
        || (a.entry.kind === b.entry.kind ? 0 : a.entry.kind === 'page' ? -1 : 1)
        || a.entry.label.length - b.entry.label.length
        || a.order - b.order);
    return ranked.slice(0, limit).map(({ entry, score, matchedAlias }) => ({ entry, score, matchedAlias }));
}

/** [start, end) ranges in `label` to highlight for the query (prefix/substring hits only). */
export function highlightRanges(label: string, query: string): [number, number][] {
    const lower = label.toLowerCase();
    const ranges: [number, number][] = [];
    const q = query.toLowerCase().trim();
    const tokens = q.length && lower.includes(q) ? [q] : normalize(query).split(' ').filter(Boolean);
    for (const t of tokens) {
        let at = -1;
        for (let i = lower.indexOf(t); i !== -1; i = lower.indexOf(t, i + 1)) {
            if (i === 0 || !/[\p{L}\p{N}]/u.test(lower[i - 1])) { at = i; break; }
            if (at === -1 && t.length >= 3) at = i;
        }
        if (at !== -1) ranges.push([at, at + t.length]);
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of ranges) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
        else merged.push([...r]);
    }
    return merged;
}
