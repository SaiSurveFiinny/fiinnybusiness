// Pure helpers behind the dashboard's "Spend speed" and "Where your money goes"
// sections (design borrowed from the founder dashboard: plain-language numbers,
// one bar, ranked list with "still running / last paid").
import {
    extractPayeeFromNote,
    isValidCounterparty,
    prettifyName,
    type TxDisplayInput,
} from "@/lib/txDisplay";

const DAY_MS = 86_400_000;

const GENERIC_CATEGORY = /^(other|others|uncategori[sz]ed|general|misc|miscellaneous|unknown|expense)$/i;

/**
 * Name to group a payment under in the ranking. Only real payee names are
 * used — never a truncated sentence from the raw message (the row titles may
 * fall back to that, but a ranked list of "Inform You That Your A" is useless).
 */
export function spendLabel(tx: TxDisplayInput): string {
    if (isValidCounterparty(tx.counterparty)) return prettifyName(tx.counterparty as string);
    const src = tx.sourceRecord?.merchant;
    if (isValidCounterparty(src)) return prettifyName(src as string);
    const payee = extractPayeeFromNote(tx.title || tx.note);
    if (payee) return payee;
    const cat = (tx.category || "").trim();
    if (cat && !GENERIC_CATEGORY.test(cat)) return cat;
    return "Other payments";
}

export interface SpendSpeed {
    /** Average spent per day over the elapsed part of the period. */
    perDay: number;
    perWeek: number;
    /** Spend projected to the end of the period at the current pace, or null. */
    projected: number | null;
    /** e.g. "by month-end"; null when there is nothing to project. */
    projectedLabel: string | null;
    daysElapsed: number;
}

const PROJECTION_LABEL: Record<string, string> = {
    W: "by week-end",
    M: "by month-end",
    Q: "by quarter-end",
    Y: "by year-end",
};

/**
 * @param period  D | W | M | Q | Y | ALL (the dashboard's period chips)
 * @param start   period start; for ALL pass the first transaction's date
 * @param end     period end
 */
export function spendSpeed(
    totalSpent: number,
    period: string,
    start: Date,
    end: Date,
    now: Date = new Date(),
): SpendSpeed {
    const until = Math.min(now.getTime(), end.getTime());
    const elapsedDays = Math.max((until - start.getTime()) / DAY_MS, 0);
    // "Today" is one day; otherwise never divide by less than a day.
    const daysElapsed = period === "D" ? 1 : Math.max(elapsedDays, 1);
    const perDay = totalSpent / daysElapsed;
    const totalDays = (end.getTime() - start.getTime()) / DAY_MS;
    const canProject = !!PROJECTION_LABEL[period] && now.getTime() < end.getTime() && totalDays > daysElapsed;
    return {
        perDay,
        perWeek: perDay * 7,
        projected: canProject ? perDay * totalDays : null,
        projectedLabel: canProject ? PROJECTION_LABEL[period] : null,
        daysElapsed,
    };
}

export interface MerchantRow {
    name: string;
    amount: number;
    /** Share of the period's total spend, 0–100. */
    pct: number;
    count: number;
    lastPaid: Date;
    /** Paid in at least two different months in the last six. */
    recurring: boolean;
    /** "running": recurring and paid in the last 40 days; "stopped": recurring, nothing since. */
    status: "running" | "stopped" | null;
}

type SpendTx = TxDisplayInput & { date: Date };

const keyOf = (tx: SpendTx) => spendLabel(tx).trim().toLowerCase();

/**
 * Ranks where the period's money went, by payee/merchant. Recurrence is judged
 * on all expenses (so a monthly subscription is recognised even when the
 * period is "This Month"), looking back six months.
 */
export function whereMoneyGoes(
    periodExpenses: SpendTx[],
    allExpenses: SpendTx[],
    now: Date = new Date(),
    limit = 7,
): { rows: MerchantRow[]; rest: { amount: number; pct: number; merchants: number } | null; total: number } {
    const total = periodExpenses.reduce((s, e) => s + (e.amount || 0), 0);
    if (total <= 0) return { rows: [], rest: null, total: 0 };

    const groups = new Map<string, { name: string; amount: number; count: number }>();
    for (const e of periodExpenses) {
        const k = keyOf(e);
        const g = groups.get(k) ?? { name: spendLabel(e), amount: 0, count: 0 };
        g.amount += e.amount || 0;
        g.count += 1;
        groups.set(k, g);
    }

    const sixMonthsAgo = now.getTime() - 183 * DAY_MS;
    const history = new Map<string, { months: Set<string>; payments: number; last: number }>();
    for (const e of allExpenses) {
        const t = e.date?.getTime?.();
        if (!t) continue;
        const k = keyOf(e);
        if (!groups.has(k)) continue;
        const h = history.get(k) ?? { months: new Set<string>(), payments: 0, last: 0 };
        if (t >= sixMonthsAgo) {
            h.months.add(`${e.date.getFullYear()}-${e.date.getMonth()}`);
            h.payments += 1;
        }
        h.last = Math.max(h.last, t);
        history.set(k, h);
    }

    const all: MerchantRow[] = [...groups.entries()]
        .map(([k, g]) => {
            const h = history.get(k);
            const recurring = !!h && h.months.size >= 2 && h.payments >= 2;
            const last = new Date(h?.last || now.getTime());
            const status: MerchantRow["status"] = recurring
                ? now.getTime() - last.getTime() <= 40 * DAY_MS ? "running" : "stopped"
                : null;
            return { name: g.name, amount: g.amount, pct: (g.amount / total) * 100, count: g.count, lastPaid: last, recurring, status };
        })
        .sort((a, b) => b.amount - a.amount);

    const rows = all.slice(0, limit);
    const restRows = all.slice(limit);
    const restAmount = restRows.reduce((s, r) => s + r.amount, 0);
    return {
        rows,
        rest: restRows.length ? { amount: restAmount, pct: (restAmount / total) * 100, merchants: restRows.length } : null,
        total,
    };
}

export const shortDate = (d: Date) =>
    d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
