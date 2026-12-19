/**
 * Canonical split / balance math for friends and groups.
 *
 * Ported line-for-line from the app's `lib/group/ledger_math.dart` so the web
 * and the app compute the same balance from the same records. Pure functions:
 * no Firebase imports, safe to unit-test.
 *
 * One deliberate addition (the app applies the same rule):
 *   participantsFor(e, ledgerOwner) adds the ledger owner when the record only
 *   names its payer and that payer is someone else. Old "they paid" records
 *   were stored with friendIds = [payer], which left the owner out and made
 *   the expense vanish from both balances.
 *
 * Sign convention everywhere: +ve => the other person owes YOU,
 * -ve => YOU owe the other person.
 */

export interface SplitTx {
    amount: number;
    payerId?: string | null;
    friendIds?: (string | null | undefined)[] | null;
    customSplits?: Record<string, number> | null;
    groupId?: string | null;
    type?: string | null;
    label?: string | null;
    isBill?: boolean | null;
}

export interface HeaderTotals {
    youOwe: number;
    owedToYou: number;
    net: number;
}

/** Same as Dart's `double.parse(v.toStringAsFixed(2))`. */
export function round2(v: number): number {
    return Number((Number(v) || 0).toFixed(2));
}

const num = (v: unknown): number => {
    const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
    return Number.isFinite(n) ? n : 0;
};

const trimId = (v: unknown): string => String(v ?? "").trim();

const payerOf = (e: SplitTx): string => trimId(e.payerId);

const hasCustomSplits = (e: SplitTx): e is SplitTx & { customSplits: Record<string, number> } =>
    !!e.customSplits && typeof e.customSplits === "object" && Object.keys(e.customSplits).length > 0;

const friendIdsOf = (e: SplitTx): string[] =>
    (Array.isArray(e.friendIds) ? e.friendIds : []).map(trimId).filter(Boolean);

/** A settle-up record (Dart `_looksLikeSettlement`). */
export function looksLikeSettlement(e: SplitTx): boolean {
    const type = String(e.type ?? "").toLowerCase();
    const label = String(e.label ?? "").toLowerCase();
    if (type.includes("settle") || label.includes("settle")) return true;
    const friendCount = Array.isArray(e.friendIds) ? e.friendIds.length : 0;
    if (e.isBill === true && friendCount === 1) return true;
    return false;
}

/**
 * Everyone on the record: payer ∪ friendIds ∪ keys(customSplits), trimmed and
 * non-empty (Dart `_participantsFor`), plus the ledger-owner repair above.
 */
export function participantsFor(e: SplitTx, ledgerOwner?: string | null): Set<string> {
    const participants = new Set<string>();
    const payer = payerOf(e);
    if (payer) participants.add(payer);
    for (const id of friendIdsOf(e)) participants.add(id);
    if (e.customSplits && typeof e.customSplits === "object") {
        for (const id of Object.keys(e.customSplits)) {
            const t = trimId(id);
            if (t) participants.add(t);
        }
    }

    const owner = trimId(ledgerOwner);
    if (owner && payer && payer !== owner && participants.size === 1 && participants.has(payer)) {
        participants.add(owner);
    }
    return participants;
}

/** Equal shares, each rounded to 2 decimals (Dart `_equalSplit`). */
export function equalSplit(amount: number, participants: Set<string>): Record<string, number> {
    if (participants.size === 0) return {};
    const rounded = round2(num(amount) / participants.size);
    const out: Record<string, number> = {};
    for (const p of participants) out[p] = rounded;
    return out;
}

/**
 * Settlement with exactly two people: the payer's share is 0 and the other
 * person's share is the full amount. Anything else splits equally
 * (Dart `_settlementSplit`).
 */
export function settlementSplit(e: SplitTx, participants: Set<string>): Record<string, number> {
    if (participants.size !== 2) return equalSplit(e.amount, participants);
    const payer = payerOf(e);
    let other = payer;
    for (const id of participants) {
        if (id !== payer) {
            other = id;
            break;
        }
    }
    const out: Record<string, number> = {};
    out[payer] = 0;
    out[other] = round2(num(e.amount));
    return out;
}

/** Per-person shares of one record: custom splits, else settlement, else equal. */
export function splitsFor(e: SplitTx, participants: Set<string>): Record<string, number> {
    if (hasCustomSplits(e)) {
        const out: Record<string, number> = {};
        for (const [k, v] of Object.entries(e.customSplits)) out[trimId(k)] = num(v);
        return out;
    }
    if (looksLikeSettlement(e)) return settlementSplit(e, participants);
    return equalSplit(e.amount, participants);
}

/**
 * What one record does to the balance between `you` and `other` (unrounded).
 * +ve => other owes you more; -ve => you owe other more; 0 => no effect
 * (one of you is not on it, or a third person paid).
 */
export function pairEffect(you: string, other: string, e: SplitTx, ledgerOwner: string = you): number {
    const participants = participantsFor(e, ledgerOwner);
    if (!participants.has(you) || !participants.has(other)) return 0;

    const splits = splitsFor(e, participants);
    const yourShare = splits[you] ?? 0;
    const otherShare = splits[other] ?? 0;

    const payer = payerOf(e);
    if (payer === you) return otherShare;
    if (payer === other) return -yourShare;
    return 0;
}

/**
 * Net between two people over a list of records (Dart `netBetween`).
 * +ve => other owes YOU. -ve => YOU owe other.
 *
 * `ledgerOwner` is whose ledger the records came from (defaults to `you`,
 * which is the case for everything the dashboard loads).
 */
export function netBetween(you: string, other: string, tx: SplitTx[], ledgerOwner: string = you): number {
    let net = 0;
    for (const expense of tx) net += pairEffect(you, other, expense, ledgerOwner);
    return round2(net);
}

/** Your net with every other member, over one group's records (Dart `pairwiseNetForUserInGroup`). */
export function pairwiseNetForUserInGroup(
    tx: SplitTx[],
    you: string,
    groupId: string,
    ledgerOwner: string = you,
): Record<string, number> {
    const scoped = tx.filter((e) => trimId(e.groupId) === groupId);
    const members = new Set<string>();
    for (const expense of scoped) {
        for (const id of participantsFor(expense, ledgerOwner)) members.add(id);
    }
    members.delete("");
    members.delete(you);

    const result: Record<string, number> = {};
    for (const member of members) {
        const net = netBetween(you, member, scoped, ledgerOwner);
        if (Math.abs(net) >= 0.005) result[member] = net;
    }
    return result;
}

/** Header totals from pairwise nets (Dart `summarizeForHeader`). */
export function summarizeForHeader(pairwise: Record<string, number>): HeaderTotals {
    let youOwe = 0;
    let owedToYou = 0;
    for (const value of Object.values(pairwise)) {
        if (value > 0) owedToYou += value;
        else if (value < 0) youOwe += -value;
    }

    youOwe = round2(youOwe);
    owedToYou = round2(owedToYou);
    const net = round2(owedToYou - youOwe);

    if (Math.abs(net) < 0.01 && Math.abs(youOwe) < 0.01 && Math.abs(owedToYou) < 0.01) {
        return { youOwe: 0, owedToYou: 0, net: 0 };
    }
    return { youOwe, owedToYou, net };
}

/**
 * Whose ledgers get a copy of a record I save: everyone on it except me,
 * the payer included (Dart `copyTargets`). A "they paid" split or a "they
 * paid me back" settlement must reach the payer, or their balance never moves.
 */
export function copyTargets(e: SplitTx, me: string): Set<string> {
    const out = participantsFor(e, me);
    out.delete(trimId(me));
    out.delete("");
    return out;
}

/** True when the record involves anyone besides its owner (friend, group or custom split). */
export function isSharedTx(e: SplitTx): boolean {
    return friendIdsOf(e).length > 0 || trimId(e.groupId) !== "" || hasCustomSplits(e);
}

/**
 * The part of a record that is really MY spending:
 *  - settlements move money between friends, they are not spending: 0
 *  - custom splits: my entry (0 when I'm not in it)
 *  - shared (friends or a group): my equal share, 0 when I'm not on it
 *  - personal: the full amount
 */
export function myShareOf(e: SplitTx, me: string): number {
    if (looksLikeSettlement(e)) return 0;
    if (hasCustomSplits(e)) {
        const mine = Object.entries(e.customSplits).find(([k]) => trimId(k) === me);
        return mine ? num(mine[1]) : 0;
    }
    if (friendIdsOf(e).length > 0 || trimId(e.groupId) !== "") {
        const participants = participantsFor(e, me);
        if (!participants.has(me)) return 0;
        return equalSplit(e.amount, participants)[me] ?? 0;
    }
    return num(e.amount);
}

/**
 * The same rows with `amount` replaced by my share, dropping rows where my
 * share is 0 (settlements, splits I'm not on). Use for spending totals and
 * charts; keep showing the original rows in transaction lists.
 */
export function withMyShare<T extends SplitTx>(rows: T[], me: string): T[] {
    const out: T[] = [];
    for (const e of rows) {
        const share = myShareOf(e, me);
        if (share !== 0) out.push(share === e.amount ? e : { ...e, amount: share });
    }
    return out;
}

/*
 * Self-check cases (tsx is not installed in this project, so these are kept as
 * an example block; paste into a scratch file and run with any TS runner).
 *
 *   const me = "+911111111111", a = "+912222222222", b = "+913333333333";
 *
 *   // I paid 300 for me + a: a owes me 150; my share 150
 *   const e1 = { amount: 300, payerId: me, friendIds: [a] };
 *   netBetween(me, a, [e1])            === 150
 *   myShareOf(e1, me)                  === 150
 *
 *   // a paid 90 for me + a + b: I owe a 30
 *   const e2 = { amount: 90, payerId: a, friendIds: [me, b], groupId: "g1" };
 *   netBetween(me, a, [e2])            === -30
 *   netBetween(me, b, [e2])            === 0        // third person paid
 *   pairwiseNetForUserInGroup([e2], me, "g1")       // { [a]: -30 }
 *
 *   // OLD "they paid" record in my ledger: friendIds = [payer]; owner repaired
 *   const e3 = { amount: 200, payerId: a, friendIds: [a] };
 *   participantsFor(e3, me)            // Set { a, me }
 *   netBetween(me, a, [e3])            === -100
 *   myShareOf(e3, me)                  === 100
 *
 *   // settlement: I pay a back 100 -> clears e3
 *   const s = { amount: 100, payerId: me, friendIds: [a], type: "Settlement", isBill: true };
 *   netBetween(me, a, [e3, s])         === 0
 *   myShareOf(s, me)                   === 0
 *
 *   // custom split: I paid 1000, a's share 700, mine 300
 *   const e4 = { amount: 1000, payerId: me, friendIds: [a], customSplits: { [me]: 300, [a]: 700 } };
 *   netBetween(me, a, [e4])            === 700
 *   myShareOf(e4, me)                  === 300
 *
 *   // personal expense
 *   myShareOf({ amount: 499, payerId: me, friendIds: [] }, me) === 499
 *
 *   // equal split rounding: 100 / 3 -> 33.33 each
 *   netBetween(me, a, [{ amount: 100, payerId: me, friendIds: [a, b] }]) === 33.33
 *
 *   summarizeForHeader({ [a]: 150, [b]: -30 }) // { youOwe: 30, owedToYou: 150, net: 120 }
 */
