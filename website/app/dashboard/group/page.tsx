"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
    ArrowDownLeft,
    ArrowUpRight,
    ChevronRight,
    HandCoins,
    Minus,
    Plus,
    Users,
} from "lucide-react";
import { useSocialData } from "@/hooks/useSocialData";
import {
    buildGroupSummaries,
    buildNameLookup,
    groupHistory,
    groupMemberBalances,
    phoneKey,
    type GroupHistoryRow,
    type GroupLike,
    type GroupSummary,
} from "@/lib/friendsLedger";
import { round2 } from "@/lib/splitMath";
import type { ExpenseItem } from "@/lib/models/ExpenseItem";
import {
    AppCta,
    AppOnlyDialog,
    BackLink,
    BalanceSummaryCard,
    ErrorBlock,
    LoadingBlock,
    MiniStat,
    Notice,
    PersonAvatar,
    SocialHeader,
    balanceLabel,
    friendHref,
    groupHref,
    rupees,
    shortDay,
    splitTitle,
} from "@/components/social/SocialUi";

// The detail view lives on this route as ?g=<groupId>: a static export cannot
// serve arbitrary /dashboard/group/<id> paths.
export default function GroupsPage() {
    return (
        <Suspense fallback={<LoadingBlock label="Loading your groups..." />}>
            <GroupsContent />
        </Suspense>
    );
}

/** "you're owed ₹X" / "you owe ₹X" / "settled up" for a whole group. */
function groupBalanceLabel(net: number): { text: string; tone: string } {
    if (net >= 0.005) return { text: `you're owed ${rupees(net)}`, tone: "text-emerald-600" };
    if (net <= -0.005) return { text: `you owe ${rupees(net)}`, tone: "text-rose-600" };
    return { text: "settled up", tone: "text-slate-400" };
}

function GroupsContent() {
    const params = useSearchParams();
    const selected = (params.get("g") ?? "").trim();
    const data = useSocialData();
    const [dialogOpen, setDialogOpen] = useState(false);

    const ready = data.status === "ready";
    const staleNames = useMemo(() => {
        const m: Record<string, string> = {};
        for (const g of data.groupMirror) if ((g.name || "").trim()) m[g.id] = `${g.name.trim()} (deleted)`;
        return m;
    }, [data.groupMirror]);
    const summaries = useMemo(
        () => (ready ? buildGroupSummaries(data.me, data.groups, data.expenses, staleNames) : []),
        [ready, data.me, data.groups, data.expenses, staleNames],
    );

    if (data.status === "loading") {
        return (
            <div className="space-y-6">
                <SocialHeader active="groups" />
                <LoadingBlock label="Working out your group balances..." />
            </div>
        );
    }

    if (data.status === "error") {
        return (
            <div className="space-y-6">
                <SocialHeader active="groups" />
                <ErrorBlock message={data.error || "Something went wrong."} onRetry={data.reload} />
            </div>
        );
    }

    if (selected) {
        const summary = summaries.find((s) => s.id === selected) ?? null;
        const group: GroupLike | null =
            data.groups.find((g) => g.id === selected) ??
            (summary ? { id: summary.id, name: summary.name, memberPhones: [] } : null);
        return (
            <GroupDetail
                key={selected}
                me={data.me}
                group={group}
                summary={summary}
                expenses={data.expenses}
                friends={data.friends}
                groups={data.groups}
            />
        );
    }

    let owedToYou = 0;
    let youOwe = 0;
    for (const s of summaries) {
        owedToYou += s.totals.owedToYou;
        youOwe += s.totals.youOwe;
    }
    const totals = { owedToYou: round2(owedToYou), youOwe: round2(youOwe), net: round2(owedToYou - youOwe) };
    const openGroups = summaries.filter((s) => s.totals.owedToYou >= 0.01 || s.totals.youOwe >= 0.01).length;

    return (
        <div className="space-y-6">
            <SocialHeader
                active="groups"
                action={
                    <button
                        onClick={() => setDialogOpen(true)}
                        className="flex items-center gap-2 px-4 py-2.5 bg-[#00796b] text-white rounded-xl font-bold text-sm hover:bg-[#00695c] transition-colors shadow-lg shadow-teal-900/10"
                    >
                        <Plus className="w-4 h-4" />
                        <span className="hidden sm:inline">Create group</span>
                    </button>
                }
            />

            {data.partial.includes("groups") && (
                <Notice text="Your groups didn't load. Groups with an open balance are still listed from your expenses." />
            )}

            <BalanceSummaryCard
                totals={totals}
                context={openGroups ? `across ${openGroups} group${openGroups === 1 ? "" : "s"}` : "in any group"}
                owedCaption="What group members still have to pay you back."
                oweCaption="What you still have to pay group members back."
            />

            <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-5 md:p-6 border-b border-slate-100">
                    <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                        Your groups
                        <span className="bg-slate-100 text-slate-600 text-xs px-2.5 py-0.5 rounded-full font-extrabold">{summaries.filter((s) => !s.missing).length}</span>
                    </h2>
                </div>

                {summaries.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
                        <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mb-4">
                            <Users className="w-8 h-8 text-slate-300" />
                        </div>
                        <h3 className="text-lg font-bold text-slate-900">No groups yet</h3>
                        <p className="text-slate-500 max-w-sm mx-auto mt-2 text-sm">
                            Create groups for trips, flats and teams in the Fiinny app. They show up here with everyone&apos;s balance.
                        </p>
                        <Link href="/download" className="mt-4 px-4 py-2 rounded-xl bg-teal-600 text-white text-sm font-semibold">
                            Get the app
                        </Link>
                    </div>
                ) : (
                    <ul className="divide-y divide-slate-100">
                        {summaries.map((s) => (
                            <GroupRow key={s.id} s={s} />
                        ))}
                    </ul>
                )}
            </div>

            <AppOnlyDialog
                open={dialogOpen}
                onClose={() => setDialogOpen(false)}
                title="Create groups in the Fiinny app"
                body="Groups are created in the app, where you pick members from your contacts. Every member sees the same group and the same expenses, and the group shows up here automatically."
            />
        </div>
    );
}

function GroupIcon({ name, seed, size = "md" }: { name: string; seed: string; size?: "md" | "lg" }) {
    return <PersonAvatar name={name} seed={`group:${seed}`} size={size} />;
}

function GroupRow({ s }: { s: GroupSummary }) {
    const bal = groupBalanceLabel(s.totals.net);
    return (
        <li>
            <Link href={groupHref(s.id)} className="group flex items-center gap-3 md:gap-4 px-4 md:px-6 py-4 hover:bg-slate-50 transition-colors">
                <GroupIcon name={s.name} seed={s.id} />
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <p className="font-bold text-slate-900 truncate group-hover:text-[#00796b] transition-colors">{s.name}</p>
                        {s.missing && (
                            <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">
                                No longer in your groups
                            </span>
                        )}
                    </div>
                    <p className="text-sm text-slate-500 truncate">
                        {s.memberCount} member{s.memberCount === 1 ? "" : "s"}
                        {s.lastActivity && <span className="text-slate-400"> · last expense {shortDay(s.lastActivity)}</span>}
                    </p>
                </div>
                <div className="text-right shrink-0">
                    <p className={`text-sm md:text-base font-bold ${bal.tone}`}>{bal.text}</p>
                    <p className="text-xs text-slate-400">{s.txCount ? `${s.txCount} expense${s.txCount === 1 ? "" : "s"}` : "no expenses yet"}</p>
                </div>
                <ChevronRight className="w-5 h-5 text-slate-300 group-hover:text-teal-600 shrink-0 hidden sm:block" />
            </Link>
        </li>
    );
}

// ---------------------------------------------------------------------------
// Detail (?g=<groupId>)
// ---------------------------------------------------------------------------

function GroupDetail({
    me,
    group,
    summary,
    expenses,
    friends,
    groups,
}: {
    me: string;
    group: GroupLike | null;
    summary: GroupSummary | null;
    expenses: ExpenseItem[];
    friends: { phone: string; name: string; avatar?: string; docId?: string }[];
    groups: GroupLike[];
}) {
    const names = useMemo(() => buildNameLookup(friends, groups), [friends, groups]);
    const members = useMemo(
        () => (group && summary ? groupMemberBalances(me, group, summary, expenses, names) : []),
        [me, group, summary, expenses, names],
    );
    const rows = useMemo(() => (group ? groupHistory(me, group.id, expenses) : []), [me, group, expenses]);

    if (!group || !summary) {
        return (
            <div className="space-y-6">
                <BackLink href="/dashboard/group" label="All groups" />
                <div className="bg-white rounded-3xl border border-dashed border-slate-200 py-20 px-6 text-center">
                    <h1 className="text-lg font-bold text-slate-900">We couldn&apos;t find this group</h1>
                    <p className="text-slate-500 text-sm mt-2">It isn&apos;t one of your groups, or it was deleted in the app.</p>
                </div>
            </div>
        );
    }

    const spent = round2(rows.filter((r) => !r.settlement).reduce((s, r) => s + (Number(r.tx.amount) || 0), 0));
    const myShare = round2(rows.reduce((s, r) => s + r.myShare, 0));
    const payerName = (id: string) => (id === me ? "You" : names.name(id, group.memberDisplayNames?.[id]));

    return (
        <div className="space-y-6">
            <BackLink href="/dashboard/group" label="All groups" />

            <div className="flex items-center gap-4">
                <GroupIcon name={summary.name} seed={summary.id} size="lg" />
                <div className="min-w-0">
                    <h1 className="text-2xl md:text-3xl font-black text-slate-900 tracking-tight truncate">{summary.name}</h1>
                    <p className="text-slate-500 text-sm">
                        {summary.memberCount} member{summary.memberCount === 1 ? "" : "s"} · {summary.txCount} expense{summary.txCount === 1 ? "" : "s"}
                        {summary.missing && " · no longer in your groups"}
                    </p>
                </div>
            </div>

            <BalanceSummaryCard
                totals={summary.totals}
                context="in this group"
                owedCaption="What members still have to pay you back here."
                oweCaption="What you still have to pay members back here."
            />

            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] gap-6 items-start">
                {/* Members */}
                <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-100">
                        <h2 className="text-lg font-bold text-slate-900">Members</h2>
                        <p className="text-xs text-slate-400 mt-0.5">Your balance with each member, from this group&apos;s expenses only.</p>
                    </div>
                    <div className="px-5 py-4 grid grid-cols-2 gap-4 border-b border-slate-100">
                        <MiniStat label="Group spending" value={rupees(spent)} caption="All expenses, settlements left out." />
                        <MiniStat label="Your share" value={rupees(myShare)} caption="What you spent in this group." />
                    </div>
                    <ul className="divide-y divide-slate-100">
                        {members.map((m) => {
                            const bal = balanceLabel(m.net);
                            const inner = (
                                <>
                                    <PersonAvatar name={m.name} avatar={m.avatar} seed={m.id} size="sm" />
                                    <p className="flex-1 min-w-0 font-semibold text-slate-900 truncate">{m.name}</p>
                                    <p className={`text-sm font-bold shrink-0 ${m.isMe ? "text-slate-400" : bal.tone}`}>
                                        {m.isMe ? `share ${rupees(myShare)}` : bal.text}
                                    </p>
                                </>
                            );
                            return (
                                <li key={m.id}>
                                    {m.isMe ? (
                                        <div className="flex items-center gap-3 px-5 py-3">{inner}</div>
                                    ) : (
                                        <Link href={friendHref(m.id)} className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50 transition-colors">
                                            {inner}
                                        </Link>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </div>

                {/* History */}
                <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden">
                    <div className="px-5 md:px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                        <h2 className="text-lg font-bold text-slate-900">Expenses</h2>
                        <p className="text-xs text-slate-400">newest first</p>
                    </div>
                    {rows.length === 0 ? (
                        <p className="py-16 text-center text-sm text-slate-500">No expenses in this group yet.</p>
                    ) : (
                        <ul className="divide-y divide-slate-100">
                            {rows.map((r) => (
                                <GroupHistoryItem key={r.tx.id} r={r} payer={payerName(r.payerId)} />
                            ))}
                        </ul>
                    )}
                </div>
            </div>

            <AppCta text="Add a group expense or settle up in the Fiinny app" />
        </div>
    );
}

function GroupHistoryItem({ r, payer }: { r: GroupHistoryRow; payer: string }) {
    const tx = r.tx as ExpenseItem;
    let icon = <Minus className="w-4 h-4 text-slate-400" />;
    let iconBg = "bg-slate-100";
    let effect = "doesn't involve you";
    let tone = "text-slate-400";

    if (r.settlement) {
        icon = <HandCoins className="w-4 h-4 text-teal-700" />;
        iconBg = "bg-teal-50";
        tone = "text-teal-700";
        effect = r.effect > 0 ? `settlement: you paid ${rupees(r.effect)}` : r.effect < 0 ? `settlement: you got ${rupees(r.effect)}` : `settlement ${rupees(tx.amount)}`;
    } else if (r.effect > 0) {
        icon = <ArrowUpRight className="w-4 h-4 text-emerald-600" />;
        iconBg = "bg-emerald-50";
        tone = "text-emerald-600";
        effect = `you lent ${rupees(r.effect)}`;
    } else if (r.effect < 0) {
        icon = <ArrowDownLeft className="w-4 h-4 text-rose-600" />;
        iconBg = "bg-rose-50";
        tone = "text-rose-600";
        effect = `you borrowed ${rupees(r.effect)}`;
    }

    const payerKey = phoneKey(r.payerId);
    return (
        <li className="flex items-center gap-3 md:gap-4 px-4 md:px-6 py-3.5">
            <div className={`w-9 h-9 rounded-full ${iconBg} flex items-center justify-center shrink-0`}>{icon}</div>
            <div className="flex-1 min-w-0">
                <p className="font-semibold text-slate-900 truncate">{splitTitle(tx, r.settlement)}</p>
                <p className="text-xs text-slate-500 truncate">
                    {shortDay(tx.date)} · {payerKey ? `${payer} paid ` : ""}{rupees(Number(tx.amount) || 0)}
                </p>
            </div>
            <div className="text-right shrink-0 max-w-[50%]">
                <p className={`text-sm font-bold ${tone}`}>{effect}</p>
                {!r.settlement && r.myShare > 0 && <p className="text-[11px] text-slate-400">your share {rupees(r.myShare)}</p>}
            </div>
        </li>
    );
}
