"use client";

import { TrendingDown, ChevronRight } from "lucide-react";
import { formatInr } from "@/lib/txDisplay";
import { shortDate, type MerchantRow } from "@/lib/spendInsights";

interface Props {
    rows: MerchantRow[];
    rest: { amount: number; pct: number; merchants: number } | null;
    total: number;
    periodLabel: string;
    onOpenTransactions?: () => void;
}

const rupees = (n: number) => `₹${formatInr(Math.round(n))}`;

/**
 * Founder-dashboard "What is causing the loss", for personal money: biggest
 * payees first, share of spend, and for repeat payments whether they are still
 * running — the easiest way to spot subscriptions and money leaks.
 */
export default function WhereMoneyGoes({ rows, rest, total, periodLabel, onOpenTransactions }: Props) {
    const period = periodLabel.toLowerCase();
    return (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 md:p-7">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                        <TrendingDown className="w-5 h-5 text-orange-500" /> Where your money goes
                    </h3>
                    <p className="text-sm text-slate-500 mt-0.5">
                        {rows.length ? `Biggest payments ${period}, out of ${rupees(total)} spent.` : `No spending ${period} yet.`}
                    </p>
                </div>
                {onOpenTransactions && (
                    <button onClick={onOpenTransactions} className="text-sm font-semibold text-teal-700 hover:text-teal-800 flex items-center gap-1 shrink-0">
                        All transactions <ChevronRight className="w-4 h-4" />
                    </button>
                )}
            </div>

            {rows.length > 0 && (
                <ol className="mt-5 divide-y divide-slate-100">
                    {rows.map((r, i) => (
                        <li key={r.name + i} className="py-3 grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-3">
                            <span className="text-xs font-bold text-slate-400">{i + 1}</span>
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <p className="font-semibold text-slate-900 truncate">{r.name}</p>
                                    {r.recurring && (
                                        <span className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-md ${r.status === "running" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-500"}`}>
                                            Repeats
                                        </span>
                                    )}
                                </div>
                                <div className="mt-1.5 h-1.5 w-full max-w-md rounded-full bg-slate-100 overflow-hidden">
                                    <div className="h-full rounded-full bg-orange-400" style={{ width: `${Math.max(r.pct, 1.5)}%` }} />
                                </div>
                                <p className="text-xs text-slate-500 mt-1.5">
                                    {r.status === "running" ? (
                                        <><span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 mr-1.5 align-middle" />Still running · last paid {shortDate(r.lastPaid)}</>
                                    ) : r.status === "stopped" ? (
                                        <><span className="inline-block w-1.5 h-1.5 rounded-full bg-slate-300 mr-1.5 align-middle" />No payment since {shortDate(r.lastPaid)}</>
                                    ) : (
                                        <>{r.count} payment{r.count === 1 ? "" : "s"} · last {shortDate(r.lastPaid)}</>
                                    )}
                                </p>
                            </div>
                            <div className="text-right">
                                <p className="font-bold text-slate-900">{rupees(r.amount)}</p>
                                <p className="text-xs text-slate-400">{r.pct < 1 ? "<1" : Math.round(r.pct)}% of spend</p>
                            </div>
                        </li>
                    ))}
                    {rest && (
                        <li className="py-3 grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-3 text-slate-500">
                            <span />
                            <p className="text-sm">Everything else · {rest.merchants} more</p>
                            <div className="text-right">
                                <p className="font-semibold">{rupees(rest.amount)}</p>
                                <p className="text-xs text-slate-400">{Math.round(rest.pct)}% of spend</p>
                            </div>
                        </li>
                    )}
                </ol>
            )}
            <p className="text-[11px] text-slate-400 mt-4">
                “Repeats” means paid in at least two different months recently. “Still running” = paid in the last 40 days.
            </p>
        </div>
    );
}
