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
    Search,
    Users,
} from "lucide-react";
import { useSocialData } from "@/hooks/useSocialData";
import {
    buildFriendBalances,
    buildNameLookup,
    formatPhone,
    maskPhone,
    pairHistory,
    phoneKey,
    totalsFor,
    type FriendBalance,
    type LedgerTx,
    type PairHistoryRow,
} from "@/lib/friendsLedger";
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
    readPhoneParam,
    rupees,
    shortDay,
    splitTitle,
} from "@/components/social/SocialUi";

// The detail view lives on this route as ?f=<phone>: a static export cannot
// serve arbitrary /dashboard/friends/<phone> paths.
export default function FriendsPage() {
    return (
        <Suspense fallback={<LoadingBlock label="Loading your friends..." />}>
            <FriendsContent />
        </Suspense>
    );
}

function FriendsContent() {
    const params = useSearchParams();
    const selected = readPhoneParam(params.get("f"));
    const data = useSocialData();
    const [query, setQuery] = useState("");
    const [dialogOpen, setDialogOpen] = useState(false);

    const ready = data.status === "ready";
    const balances = useMemo(
        () => (ready ? buildFriendBalances(data.me, data.friends, data.groups, data.expenses) : []),
        [ready, data.me, data.friends, data.groups, data.expenses],
    );
    const names = useMemo(() => buildNameLookup(data.friends, data.groups), [data.friends, data.groups]);
    const groupNames = useMemo(() => {
        const m: Record<string, string> = {};
        for (const g of [...data.groupMirror, ...data.groups]) m[g.id] = (g.name || "").trim() || "Group";
        return m;
    }, [data.groups, data.groupMirror]);

    if (data.status === "loading") {
        return (
            <div className="space-y-6">
                <SocialHeader active="friends" />
                <LoadingBlock label="Working out your balances..." />
            </div>
        );
    }

    if (data.status === "error") {
        return (
            <div className="space-y-6">
                <SocialHeader active="friends" />
                <ErrorBlock message={data.error || "Something went wrong."} onRetry={data.reload} />
            </div>
        );
    }

    if (selected) {
        const key = phoneKey(selected);
        const found = balances.find((b) => phoneKey(b.id) === key || phoneKey(b.phone) === key);
        return (
            <FriendDetail
                key={selected}
                me={data.me}
                person={found ?? null}
                fallbackId={selected}
                fallbackName={names.name(selected)}
                expenses={data.expenses}
                groupNames={groupNames}
            />
        );
    }

    const q = query.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    const visible = q
        ? balances.filter(
            (b) =>
                b.name.toLowerCase().includes(q) ||
                (qDigits.length >= 3 && b.phone.replace(/\D/g, "").includes(qDigits)),
        )
        : balances;
    const open = balances.filter((b) => Math.abs(b.net) >= 0.005);
    const totals = totalsFor(balances);
    const friendCount = balances.filter((b) => b.isFriend).length;

    return (
        <div className="space-y-6">
            <SocialHeader
                active="friends"
                action={
                    <button
                        onClick={() => setDialogOpen(true)}
                        className="flex items-center gap-2 px-4 py-2.5 bg-[#00796b] text-white rounded-xl font-bold text-sm hover:bg-[#00695c] transition-colors shadow-lg shadow-teal-900/10"
                    >
                        <Plus className="w-4 h-4" />
                        <span className="hidden sm:inline">Add friend</span>
                    </button>
                }
            />

            {data.partial.includes("friends") && (
                <Notice text="Your friends list didn't load. Showing the people in your splits who still have an open balance." />
            )}

            <BalanceSummaryCard
                totals={totals}
                context={open.length ? `across ${open.length} ${open.length === 1 ? "person" : "people"}` : "with anyone"}
            />

            <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-5 md:p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                        Your friends
                        <span className="bg-slate-100 text-slate-600 text-xs px-2.5 py-0.5 rounded-full font-extrabold">{friendCount}</span>
                    </h2>
                    {balances.length > 0 && (
                        <div className="relative sm:w-72">
                            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="search"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder="Search by name or phone"
                                aria-label="Search friends by name or phone"
                                className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 focus:bg-white transition-all"
                            />
                        </div>
                    )}
                </div>

                {balances.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 px-6 text-center">
                        <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mb-4">
                            <Users className="w-8 h-8 text-slate-300" />
                        </div>
                        <h3 className="text-lg font-bold text-slate-900">No friends yet</h3>
                        <p className="text-slate-500 max-w-sm mx-auto mt-2 text-sm">
                            Add friends and split bills in the Fiinny app. Their balances show up here as soon as you share an expense.
                        </p>
                        <Link href="/download" className="mt-4 px-4 py-2 rounded-xl bg-teal-600 text-white text-sm font-semibold">
                            Get the app
                        </Link>
                    </div>
                ) : visible.length === 0 ? (
                    <p className="py-16 text-center text-sm text-slate-500">No one matches &ldquo;{query.trim()}&rdquo;.</p>
                ) : (
                    <ul className="divide-y divide-slate-100">
                        {visible.map((b) => (
                            <FriendRow key={b.id} b={b} />
                        ))}
                    </ul>
                )}
            </div>

            <AppOnlyDialog
                open={dialogOpen}
                onClose={() => setDialogOpen(false)}
                title="Add friends in the Fiinny app"
                body="Adding a friend in the app links you on both sides, so you both see the same splits and the same balance. Friends you add there show up here automatically."
            />
        </div>
    );
}

function FriendRow({ b }: { b: FriendBalance }) {
    const bal = balanceLabel(b.net);
    return (
        <li>
            <Link href={friendHref(b.phone)} className="group flex items-center gap-3 md:gap-4 px-4 md:px-6 py-4 hover:bg-slate-50 transition-colors">
                <PersonAvatar name={b.name} avatar={b.avatar} seed={b.id} />
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <p className="font-bold text-slate-900 truncate group-hover:text-[#00796b] transition-colors">{b.name}</p>
                        {!b.isFriend && (
                            <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">
                                Not in friends
                            </span>
                        )}
                    </div>
                    <p className="text-sm text-slate-500 truncate">
                        {maskPhone(b.phone)}
                        {b.lastActivity && <span className="text-slate-400"> · last split {shortDay(b.lastActivity)}</span>}
                    </p>
                </div>
                <div className="text-right shrink-0">
                    <p className={`text-sm md:text-base font-bold ${bal.tone}`}>{bal.text}</p>
                    <p className="text-xs text-slate-400">
                        {b.txCount ? `${b.txCount} shared record${b.txCount === 1 ? "" : "s"}` : "nothing shared yet"}
                    </p>
                </div>
                <ChevronRight className="w-5 h-5 text-slate-300 group-hover:text-teal-600 shrink-0 hidden sm:block" />
            </Link>
        </li>
    );
}

// ---------------------------------------------------------------------------
// Detail (?f=<phone>)
// ---------------------------------------------------------------------------

function FriendDetail({
    me,
    person,
    fallbackId,
    fallbackName,
    expenses,
    groupNames,
}: {
    me: string;
    person: FriendBalance | null;
    fallbackId: string;
    fallbackName: string;
    expenses: LedgerTx[];
    groupNames: Record<string, string>;
}) {
    const id = person?.id ?? fallbackId;
    const name = person?.name ?? fallbackName;
    const phone = person?.phone ?? fallbackId;
    const rows = useMemo(() => pairHistory(me, id, expenses), [me, id, expenses]);
    // Newest row carries the running balance after every record (same as netBetween).
    const net = rows.length ? rows[0].running : 0;
    const firstName = name.split(" ")[0] || name;
    const settled = Math.abs(net) < 0.005;

    if (!person && rows.length === 0) {
        return (
            <div className="space-y-6">
                <BackLink href="/dashboard/friends" label="All friends" />
                <div className="bg-white rounded-3xl border border-dashed border-slate-200 py-20 px-6 text-center">
                    <h1 className="text-lg font-bold text-slate-900">{name}</h1>
                    <p className="text-slate-500 text-sm mt-2">
                        Not in your friends list, and you have no shared expenses with them yet.
                    </p>
                </div>
            </div>
        );
    }

    let lent = 0, borrowed = 0, paidBack = 0, gotBack = 0;
    for (const r of rows) {
        if (r.settlement) {
            if (r.effect > 0) paidBack += r.effect;
            else gotBack += -r.effect;
        } else if (r.effect > 0) lent += r.effect;
        else borrowed += -r.effect;
    }
    const panel = settled ? "from-slate-600 to-slate-800" : net < 0 ? "from-rose-600 to-red-700" : "from-teal-600 to-emerald-700";

    return (
        <div className="space-y-6">
            <BackLink href="/dashboard/friends" label="All friends" />

            <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
                <div className={`bg-gradient-to-br ${panel} text-white p-6 md:p-7`}>
                    <div className="flex items-center gap-3">
                        <PersonAvatar name={name} avatar={person?.avatar} seed={id} />
                        <div className="min-w-0">
                            <h1 className="text-xl font-black tracking-tight truncate">{name}</h1>
                            <p className="text-sm text-white/80 truncate">{formatPhone(phone)}</p>
                        </div>
                    </div>
                    <p className="text-xs font-bold uppercase tracking-widest text-white/80 mt-6">
                        {settled ? "Settled up" : net < 0 ? `You owe ${firstName}` : `${firstName} owes you`}
                    </p>
                    <p className="text-4xl font-black tracking-tight mt-1">{rupees(net)}</p>
                    {person && !person.isFriend && (
                        <p className="text-xs text-white/80 mt-3">Not in your friends list: this balance comes from shared or group expenses.</p>
                    )}
                </div>
                <div className="p-6 md:p-7 grid grid-cols-2 gap-4 content-center">
                    <MiniStat label="You lent" value={rupees(lent)} caption={`${firstName}'s share of bills you paid.`} />
                    <MiniStat label="You borrowed" value={rupees(borrowed)} caption={`Your share of bills ${firstName} paid.`} />
                    <MiniStat label="You paid back" value={rupees(paidBack)} caption="Settlements you made." />
                    <MiniStat label="Paid back to you" value={rupees(gotBack)} caption={`Settlements ${firstName} made.`} />
                </div>
            </div>

            <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="px-5 md:px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
                    <h2 className="text-lg font-bold text-slate-900">History</h2>
                    <p className="text-xs text-slate-400">{rows.length} record{rows.length === 1 ? "" : "s"}, newest first</p>
                </div>
                {rows.length === 0 ? (
                    <p className="py-16 text-center text-sm text-slate-500">No shared expenses with {firstName} yet.</p>
                ) : (
                    <ul className="divide-y divide-slate-100">
                        {rows.map((r) => (
                            <HistoryRow
                                key={r.tx.id}
                                r={r}
                                me={me}
                                otherId={id}
                                firstName={firstName}
                                groupName={r.tx.groupId ? groupNames[String(r.tx.groupId).trim()] || "Group" : null}
                            />
                        ))}
                    </ul>
                )}
            </div>

            <AppCta text={`Settle up or add a split with ${firstName} in the Fiinny app`} />
        </div>
    );
}

function HistoryRow({ r, me, otherId, firstName, groupName }: { r: PairHistoryRow; me: string; otherId: string; firstName: string; groupName: string | null }) {
    const tx = r.tx as ExpenseItem;
    const payer = String(tx.payerId ?? "").trim();
    const paidBy = payer === me ? "you paid " : payer === otherId ? `${firstName} paid ` : "someone else paid ";
    let icon = <Minus className="w-4 h-4 text-slate-400" />;
    let iconBg = "bg-slate-100";
    let effect = "not between you two";
    let tone = "text-slate-400";

    if (r.settlement) {
        icon = <HandCoins className="w-4 h-4 text-teal-700" />;
        iconBg = "bg-teal-50";
        tone = "text-teal-700";
        effect = r.effect > 0
            ? `settlement: you paid ${rupees(r.effect)}`
            : r.effect < 0
                ? `settlement: ${firstName} paid ${rupees(r.effect)}`
                : `settlement ${rupees(tx.amount)}`;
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

    return (
        <li className="flex items-center gap-3 md:gap-4 px-4 md:px-6 py-3.5">
            <div className={`w-9 h-9 rounded-full ${iconBg} flex items-center justify-center shrink-0`}>{icon}</div>
            <div className="flex-1 min-w-0">
                <p className="font-semibold text-slate-900 truncate">{splitTitle(tx, r.settlement)}</p>
                <p className="text-xs text-slate-500 truncate">
                    {shortDay(tx.date)} · {r.settlement ? "" : paidBy}
                    {rupees(Number(tx.amount) || 0)}
                    {groupName && <span className="ml-1.5 inline-block px-1.5 py-px rounded bg-slate-100 text-slate-600">{groupName}</span>}
                </p>
            </div>
            <div className="text-right shrink-0 max-w-[50%]">
                <p className={`text-sm font-bold ${tone}`}>{effect}</p>
                <p className="text-[11px] text-slate-400">
                    {Math.abs(r.running) < 0.005
                        ? "balance: settled"
                        : `balance: ${r.running > 0 ? `${firstName} owes you` : "you owe"} ${rupees(r.running)}`}
                </p>
            </div>
        </li>
    );
}
