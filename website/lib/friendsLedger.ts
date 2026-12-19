/**
 * View models for the web Friends / Groups pages, built on the canonical
 * split math in lib/splitMath.ts. Pure: no Firebase imports.
 *
 * Every balance is computed from the signed-in user's own ledger
 * (users/{me}/expenses), which also holds the copies of splits other people
 * created with them, so the numbers match the app's.
 */
import {
    looksLikeSettlement,
    myShareOf,
    netBetween,
    pairEffect,
    pairwiseNetForUserInGroup,
    participantsFor,
    round2,
    summarizeForHeader,
    type HeaderTotals,
    type SplitTx,
} from "@/lib/splitMath";

export type LedgerTx = SplitTx & { id: string; date: Date };

export interface FriendLike {
    phone: string;
    name: string;
    avatar?: string;
    docId?: string;
}

export interface GroupLike {
    id: string;
    name: string;
    memberPhones: string[];
    memberDisplayNames?: Record<string, string>;
    memberAvatars?: Record<string, string>;
    createdAt?: Date;
}

// ---------------------------------------------------------------------------
// Phones and names
// ---------------------------------------------------------------------------

/** Loose key for matching the same phone written differently ("+91 98765 43210" vs "9876543210"). */
export function phoneKey(id: string | null | undefined): string {
    const raw = String(id ?? "").trim();
    if (!raw) return "";
    const digits = raw.replace(/\D/g, "");
    // Not a phone (e.g. a uid): match exactly.
    if (digits.length < 8 || /[A-Za-z]/.test(raw)) return raw;
    if (digits.length === 10) return `91${digits}`;
    if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
    return digits;
}

export function isPhoneLike(id: string | null | undefined): boolean {
    const raw = String(id ?? "").trim();
    return /^\+?[\d\s\-()]{8,}$/.test(raw);
}

/** "+91 98•••• 4321" */
export function maskPhone(id: string | null | undefined): string {
    const raw = String(id ?? "").trim();
    if (!isPhoneLike(raw)) return raw ? "Unknown number" : "";
    const digits = raw.replace(/\D/g, "");
    if (digits.length > 10) {
        const national = digits.slice(-10);
        const cc = digits.slice(0, digits.length - 10);
        return `+${cc} ${national.slice(0, 2)}•••• ${national.slice(-4)}`;
    }
    return `${digits.slice(0, 2)}•••• ${digits.slice(-4)}`;
}

/** "+91 98765 43210" for Indian numbers, otherwise the stored text. */
export function formatPhone(id: string | null | undefined): string {
    const raw = String(id ?? "").trim();
    const digits = raw.replace(/\D/g, "");
    if (raw.startsWith("+91") && digits.length === 12) {
        const n = digits.slice(2);
        return `+91 ${n.slice(0, 5)} ${n.slice(5)}`;
    }
    return raw;
}

/**
 * Maps a friend/member phone to the exact id used in the ledger records, so
 * the math (which compares ids exactly, like the app) sees the same person.
 */
export function buildIdResolver(expenses: LedgerTx[], me: string) {
    const byKey = new Map<string, string>();
    for (const e of expenses) {
        for (const id of participantsFor(e, me)) {
            const k = phoneKey(id);
            if (k && !byKey.has(k)) byKey.set(k, id);
        }
    }
    return (...candidates: (string | null | undefined)[]): string => {
        for (const c of candidates) {
            const k = phoneKey(c);
            if (k && byKey.has(k)) return byKey.get(k)!;
        }
        const first = candidates.map((c) => String(c ?? "").trim()).find(Boolean);
        return first || "";
    };
}

/** Name lookup: friends first, then names stored on groups. */
export function buildNameLookup(friends: FriendLike[], groups: GroupLike[]) {
    const names = new Map<string, string>();
    const avatars = new Map<string, string>();
    for (const g of groups) {
        for (const [phone, name] of Object.entries(g.memberDisplayNames || {})) {
            const k = phoneKey(phone);
            if (k && (name || "").trim() && !names.has(k)) names.set(k, name.trim());
        }
        for (const [phone, avatar] of Object.entries(g.memberAvatars || {})) {
            const k = phoneKey(phone);
            if (k && (avatar || "").trim() && !avatars.has(k)) avatars.set(k, avatar.trim());
        }
    }
    for (const f of friends) {
        for (const id of [f.phone, f.docId]) {
            const k = phoneKey(id);
            if (!k) continue;
            if ((f.name || "").trim()) names.set(k, f.name.trim());
            if ((f.avatar || "").trim()) avatars.set(k, f.avatar!.trim());
        }
    }
    return {
        name: (id: string | null | undefined, fallback?: string) =>
            names.get(phoneKey(id)) || fallback || maskPhone(id) || "Someone",
        avatar: (id: string | null | undefined) => avatars.get(phoneKey(id)),
        has: (id: string | null | undefined) => names.has(phoneKey(id)),
    };
}

// ---------------------------------------------------------------------------
// Friends
// ---------------------------------------------------------------------------

export interface FriendBalance {
    /** Id as used in the ledger records (what the math compares). */
    id: string;
    /** Phone to show / link with. */
    phone: string;
    name: string;
    avatar?: string;
    /** In the user's friends list (false: only seen in splits / groups). */
    isFriend: boolean;
    /** +ve => owes you; -ve => you owe. */
    net: number;
    lastActivity: Date | null;
    txCount: number;
}

/** Records involving at least two people, one of them me. */
export function sharedWithMe(expenses: LedgerTx[], me: string): LedgerTx[] {
    return expenses.filter((e) => {
        const p = participantsFor(e, me);
        return p.size >= 2 && p.has(me);
    });
}

const involves = (e: LedgerTx, me: string, other: string) => {
    const p = participantsFor(e, me);
    return p.has(me) && p.has(other);
};

export function buildFriendBalances(
    me: string,
    friends: FriendLike[],
    groups: GroupLike[],
    expenses: LedgerTx[],
): FriendBalance[] {
    const shared = sharedWithMe(expenses, me);
    const resolve = buildIdResolver(shared, me);
    const names = buildNameLookup(friends, groups);
    const out: FriendBalance[] = [];
    const seen = new Set<string>([phoneKey(me)]);

    const summarize = (id: string) => {
        const history = shared.filter((e) => involves(e, me, id));
        const last = history.reduce<Date | null>((m, e) => (!m || e.date > m ? e.date : m), null);
        return { net: netBetween(me, id, history), lastActivity: last, txCount: history.length };
    };

    for (const f of friends) {
        const id = resolve(f.phone, f.docId);
        const k = phoneKey(id);
        if (!id || seen.has(k)) continue;
        seen.add(k);
        out.push({
            id,
            phone: f.phone || f.docId || id,
            name: (f.name || "").trim() || maskPhone(f.phone || id),
            avatar: f.avatar,
            isFriend: true,
            ...summarize(id),
        });
    }

    // People with an open balance who are not (or no longer) in the friends list.
    const others = new Set<string>();
    for (const e of shared) for (const id of participantsFor(e, me)) others.add(id);
    for (const id of others) {
        const k = phoneKey(id);
        if (!id || seen.has(k)) continue;
        seen.add(k);
        const s = summarize(id);
        if (Math.abs(s.net) < 0.005) continue;
        out.push({ id, phone: id, name: names.name(id), avatar: names.avatar(id), isFriend: false, ...s });
    }

    return out.sort(
        (a, b) =>
            Math.abs(b.net) - Math.abs(a.net) ||
            (b.lastActivity?.getTime() ?? 0) - (a.lastActivity?.getTime() ?? 0) ||
            a.name.localeCompare(b.name),
    );
}

export function totalsFor(balances: { id: string; net: number }[]): HeaderTotals {
    const pairwise: Record<string, number> = {};
    for (const b of balances) pairwise[b.id] = (pairwise[b.id] ?? 0) + b.net;
    return summarizeForHeader(pairwise);
}

export interface PairHistoryRow {
    tx: LedgerTx;
    settlement: boolean;
    /** Effect on the balance with this person: +ve => they owe you more. */
    effect: number;
    /** Balance with this person after this record (+ve => owes you). */
    running: number;
}

/** Every record with both of us on it, newest first, with a running balance. */
export function pairHistory(me: string, otherId: string, expenses: LedgerTx[]): PairHistoryRow[] {
    const rows = expenses
        .filter((e) => involves(e, me, otherId))
        .sort((a, b) => a.date.getTime() - b.date.getTime());
    let running = 0;
    const out = rows.map((tx) => {
        const effect = pairEffect(me, otherId, tx);
        running += effect;
        return { tx, settlement: looksLikeSettlement(tx), effect: round2(effect), running: round2(running) };
    });
    return out.reverse();
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export interface GroupSummary {
    id: string;
    name: string;
    memberCount: number;
    /** Not in the user's groups any more (deleted or left), but money is still open. */
    missing: boolean;
    totals: HeaderTotals;
    pairwise: Record<string, number>;
    lastActivity: Date | null;
    txCount: number;
}

const groupTx = (expenses: LedgerTx[], groupId: string) =>
    expenses.filter((e) => String(e.groupId ?? "").trim() === groupId);

export function summarizeGroup(me: string, group: GroupLike, expenses: LedgerTx[], missing = false): GroupSummary {
    const scoped = groupTx(expenses, group.id);
    const pairwise = pairwiseNetForUserInGroup(scoped, me, group.id);
    const last = scoped.reduce<Date | null>((m, e) => (!m || e.date > m ? e.date : m), null);
    const members = new Set((group.memberPhones || []).map(phoneKey).filter(Boolean));
    for (const id of Object.keys(pairwise)) members.add(phoneKey(id));
    members.add(phoneKey(me));
    return {
        id: group.id,
        name: (group.name || "").trim() || "Untitled group",
        memberCount: members.size,
        missing,
        totals: summarizeForHeader(pairwise),
        pairwise,
        lastActivity: last,
        txCount: scoped.length,
    };
}

/**
 * Summaries for the user's groups, plus groups that only exist in the ledger
 * (deleted / left) when they still carry an open balance. `staleNames` names
 * those from the users/{me}/groups mirror when available.
 */
export function buildGroupSummaries(
    me: string,
    groups: GroupLike[],
    expenses: LedgerTx[],
    staleNames: Record<string, string> = {},
): GroupSummary[] {
    const known = new Set(groups.map((g) => g.id));
    const out = groups.map((g) => summarizeGroup(me, g, expenses));

    const orphanIds = new Set<string>();
    for (const e of expenses) {
        const gid = String(e.groupId ?? "").trim();
        if (gid && !known.has(gid)) orphanIds.add(gid);
    }
    for (const gid of orphanIds) {
        const s = summarizeGroup(me, { id: gid, name: staleNames[gid] || "Deleted group", memberPhones: [] }, expenses, true);
        if (Math.abs(s.totals.net) >= 0.01 || s.totals.owedToYou >= 0.01 || s.totals.youOwe >= 0.01) out.push(s);
    }

    return out.sort(
        (a, b) =>
            Math.abs(b.totals.net) - Math.abs(a.totals.net) ||
            (b.lastActivity?.getTime() ?? 0) - (a.lastActivity?.getTime() ?? 0) ||
            a.name.localeCompare(b.name),
    );
}

export interface GroupMemberBalance {
    id: string;
    name: string;
    avatar?: string;
    isMe: boolean;
    /** +ve => owes you; -ve => you owe. Always 0 for me. */
    net: number;
}

export function groupMemberBalances(
    me: string,
    group: GroupLike,
    summary: GroupSummary,
    expenses: LedgerTx[],
    names: ReturnType<typeof buildNameLookup>,
): GroupMemberBalance[] {
    const scoped = groupTx(expenses, group.id);
    const resolve = buildIdResolver(scoped, me);
    const seen = new Set<string>();
    const out: GroupMemberBalance[] = [];
    const add = (rawId: string) => {
        const id = resolve(rawId);
        const k = phoneKey(id);
        if (!k || seen.has(k)) return;
        seen.add(k);
        const isMe = k === phoneKey(me);
        out.push({
            id,
            name: isMe ? "You" : names.name(id, group.memberDisplayNames?.[rawId]),
            avatar: names.avatar(id),
            isMe,
            net: isMe ? 0 : summary.pairwise[id] ?? 0,
        });
    };
    add(me);
    for (const p of group.memberPhones || []) add(p);
    for (const id of Object.keys(summary.pairwise)) add(id);
    return out.sort((a, b) => Number(b.isMe) - Number(a.isMe) || Math.abs(b.net) - Math.abs(a.net) || a.name.localeCompare(b.name));
}

export interface GroupHistoryRow {
    tx: LedgerTx;
    settlement: boolean;
    payerId: string;
    /** My net effect across everyone on the record: +ve => I lent, -ve => I borrowed. */
    effect: number;
    /** My spending share of the record (0 for settlements). */
    myShare: number;
}

export function groupHistory(me: string, groupId: string, expenses: LedgerTx[]): GroupHistoryRow[] {
    return groupTx(expenses, groupId)
        .sort((a, b) => b.date.getTime() - a.date.getTime())
        .map((tx) => {
            let effect = 0;
            for (const other of participantsFor(tx, me)) {
                if (other !== me) effect += pairEffect(me, other, tx);
            }
            return {
                tx,
                settlement: looksLikeSettlement(tx),
                payerId: String(tx.payerId ?? "").trim(),
                effect: round2(effect),
                myShare: round2(myShareOf(tx, me)),
            };
        });
}
