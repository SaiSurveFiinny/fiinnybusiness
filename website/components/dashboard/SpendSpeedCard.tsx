"use client";

import { Gauge } from "lucide-react";
import { formatInr } from "@/lib/txDisplay";
import type { SpendSpeed } from "@/lib/spendInsights";

interface Props {
    speed: SpendSpeed;
    totalSpent: number;
    totalIncome: number;
    /** e.g. "This Month" */
    periodLabel: string;
}

const rupees = (n: number) => `₹${formatInr(Math.round(n))}`;

/**
 * Founder-dashboard style hero: how fast money is going out (left) and one bar
 * that shows spent vs what came in (right), every number with a one-line caption.
 */
export default function SpendSpeedCard({ speed, totalSpent, totalIncome, periodLabel }: Props) {
    const period = periodLabel.toLowerCase();
    const overspent = totalIncome > 0 && totalSpent > totalIncome;
    const left = totalIncome - totalSpent;
    const spentPctOfIncome = totalIncome > 0 ? (totalSpent / totalIncome) * 100 : null;

    // Bar: within income → [spent | left]; overspent → [income covered | extra spent]
    const base = Math.max(totalIncome, totalSpent, 1);
    const spentWithinIncome = Math.min(totalSpent, totalIncome);
    const segSpent = (spentWithinIncome / base) * 100;
    const segLeft = left > 0 ? (left / base) * 100 : 0;
    const segOver = overspent ? ((totalSpent - totalIncome) / base) * 100 : 0;
    const noIncome = totalIncome <= 0;

    const tone = overspent
        ? "from-rose-600 to-red-700 shadow-rose-900/20"
        : "from-teal-600 to-emerald-700 shadow-teal-900/20";

    return (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
            {/* Left: spend speed */}
            <div className={`bg-gradient-to-br ${tone} text-white p-6 md:p-7 shadow-lg`}>
                <div className="flex items-center gap-2 text-white/80 text-xs font-bold uppercase tracking-widest">
                    <Gauge className="w-4 h-4" /> Spend speed · {period}
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3">
                    <div className="bg-white/10 rounded-2xl p-3">
                        <p className="text-2xl md:text-3xl font-black tracking-tight">{rupees(speed.perDay)}</p>
                        <p className="text-xs text-white/75 mt-0.5">a day</p>
                    </div>
                    <div className="bg-white/10 rounded-2xl p-3">
                        <p className="text-2xl md:text-3xl font-black tracking-tight">{rupees(speed.perWeek)}</p>
                        <p className="text-xs text-white/75 mt-0.5">a week</p>
                    </div>
                </div>
                {speed.projected !== null ? (
                    <div className="mt-3 bg-white rounded-2xl p-3 text-slate-900">
                        <p className="text-xl font-black tracking-tight">{rupees(speed.projected)}</p>
                        <p className="text-xs text-slate-500 mt-0.5">at this pace, {speed.projectedLabel}</p>
                    </div>
                ) : null}
                <p className="text-[11px] text-white/70 mt-4 leading-relaxed">
                    Average of what you spent {period}, over {Math.round(speed.daysElapsed)} day{Math.round(speed.daysElapsed) === 1 ? "" : "s"} so far.
                </p>
            </div>

            {/* Right: one bar for the period */}
            <div className="p-6 md:p-7">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-2xl font-black text-slate-900 tracking-tight">
                        {noIncome ? "No income recorded" : `${Math.round(spentPctOfIncome!)}% of income spent`}
                    </p>
                    <p className="text-sm text-slate-500">
                        {noIncome
                            ? `nothing came in ${period} yet`
                            : overspent
                                ? <span className="text-rose-600 font-semibold">{rupees(totalSpent - totalIncome)} more than you earned</span>
                                : <>{rupees(left)} left {period}</>}
                    </p>
                </div>

                <div className="mt-4 h-4 w-full rounded-full bg-slate-100 overflow-hidden flex" role="img"
                    aria-label={noIncome ? "No income this period" : `Spent ${Math.round(spentPctOfIncome!)} percent of income`}>
                    {noIncome ? (
                        <div className="h-full bg-orange-400" style={{ width: totalSpent > 0 ? "100%" : "0%" }} />
                    ) : (
                        <>
                            <div className="h-full bg-orange-400" style={{ width: `${segSpent}%` }} />
                            {segLeft > 0 && <div className="h-full bg-emerald-500" style={{ width: `${segLeft}%` }} />}
                            {segOver > 0 && (
                                <div className="h-full bg-rose-500"
                                    style={{ width: `${segOver}%`, backgroundImage: "repeating-linear-gradient(45deg, rgba(255,255,255,.25) 0 6px, transparent 6px 12px)" }} />
                            )}
                        </>
                    )}
                </div>

                <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <Legend dot="bg-emerald-600" label="Came in" value={rupees(totalIncome)} caption={`Salary, transfers and refunds received ${period}.`} />
                    <Legend dot="bg-orange-400" label="Spent" value={rupees(totalSpent)} caption="Card, UPI and bank payments picked up by Fiinny." />
                    {overspent ? (
                        <Legend dot="bg-rose-500" label="Overspent" value={rupees(totalSpent - totalIncome)} caption="Paid from savings or credit, not from income." danger />
                    ) : (
                        <Legend dot="bg-emerald-500" label="Left" value={rupees(Math.max(left, 0))} caption={`What remains of ${period}'s income.`} />
                    )}
                </div>
            </div>
        </div>
    );
}

function Legend({ dot, label, value, caption, danger }: { dot: string; label: string; value: string; caption: string; danger?: boolean }) {
    return (
        <div>
            <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                <span className={`w-2 h-2 rounded-full ${dot}`} /> {label}
            </p>
            <p className={`text-xl font-bold mt-0.5 ${danger ? "text-rose-600" : "text-slate-900"}`}>{value}</p>
            <p className="text-xs text-slate-400 mt-0.5 leading-snug">{caption}</p>
        </div>
    );
}
