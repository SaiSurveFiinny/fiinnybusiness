"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertCircle, ArrowLeft, Download, Loader2, Smartphone, X } from "lucide-react";
import { formatInr, getTxTitle } from "@/lib/txDisplay";
import type { HeaderTotals } from "@/lib/splitMath";
import type { ExpenseItem } from "@/lib/models/ExpenseItem";

export const rupees = (n: number) => `₹${formatInr(Math.abs(n))}`;

/** Detail views live on the list routes as query params: a static export can't serve /dashboard/friends/<phone>. */
export const friendHref = (phone: string) => `/dashboard/friends?f=${encodeURIComponent(phone)}`;
export const groupHref = (groupId: string) => `/dashboard/group?g=${encodeURIComponent(groupId)}`;

/** "+91…" in a query string arrives as " 91…" when the + was not encoded. */
export function readPhoneParam(value: string | null): string {
    return (value ?? "").replace(/^ (?=\d)/, "+").trim();
}

/** Row title for a split: what the person typed (label) beats the parsed fallbacks. */
export function splitTitle(tx: ExpenseItem, settlement: boolean): string {
    if (settlement) return "Settlement";
    return getTxTitle({ ...tx, title: tx.title || tx.label, category: tx.category || tx.type, kind: "expense" });
}

/** "owes you ₹X" (green) / "you owe ₹X" (rose) / "settled up" (grey). */
export function balanceLabel(net: number): { text: string; tone: string } {
    if (net >= 0.005) return { text: `owes you ${rupees(net)}`, tone: "text-emerald-600" };
    if (net <= -0.005) return { text: `you owe ${rupees(net)}`, tone: "text-rose-600" };
    return { text: "settled up", tone: "text-slate-400" };
}

export const shortDay = (d: Date | null | undefined) =>
    d ? d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) : "";

// ---------------------------------------------------------------------------
// Page header with the Friends | Groups switcher
// ---------------------------------------------------------------------------

export function SocialHeader({ active, action }: { active: "friends" | "groups"; action?: React.ReactNode }) {
    const tab = (key: "friends" | "groups", label: string, href: string) =>
        active === key ? (
            <span className="px-5 py-2 bg-white text-slate-900 shadow-sm rounded-xl font-bold text-sm ring-1 ring-black/5">{label}</span>
        ) : (
            <Link href={href} className="px-5 py-2 text-slate-500 hover:text-slate-900 hover:bg-slate-200/50 rounded-xl font-medium text-sm transition-colors">
                {label}
            </Link>
        );

    return (
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
                <h1 className="text-3xl md:text-4xl font-black text-slate-900 tracking-tight">Friends &amp; groups</h1>
                <p className="text-slate-500 mt-1">Who owes whom, worked out from your shared expenses.</p>
            </div>
            <div className="flex items-center gap-3 self-start md:self-auto">
                <div className="flex bg-slate-100 p-1.5 rounded-2xl">
                    {tab("friends", "Friends", "/dashboard/friends")}
                    {tab("groups", "Groups", "/dashboard/group")}
                </div>
                {action}
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Summary: owed to you / you owe / net, one bar (founder-dashboard style)
// ---------------------------------------------------------------------------

function Stat({ dot, label, value, caption, tone }: { dot: string; label: string; value: string; caption: string; tone?: string }) {
    return (
        <div>
            <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                <span className={`w-2 h-2 rounded-full ${dot}`} /> {label}
            </p>
            <p className={`text-xl font-bold mt-0.5 ${tone || "text-slate-900"}`}>{value}</p>
            <p className="text-xs text-slate-400 mt-0.5 leading-snug">{caption}</p>
        </div>
    );
}

export function BalanceSummaryCard({
    totals,
    context,
    owedCaption = "What friends still have to pay you back.",
    oweCaption = "What you still have to pay friends back.",
}: {
    totals: HeaderTotals;
    /** e.g. "across 4 friends" */
    context: string;
    owedCaption?: string;
    oweCaption?: string;
}) {
    const { owedToYou, youOwe, net } = totals;
    const settled = owedToYou < 0.01 && youOwe < 0.01;
    const base = Math.max(owedToYou + youOwe, 1);
    const panel = settled
        ? "from-slate-600 to-slate-800"
        : net < 0
            ? "from-rose-600 to-red-700"
            : "from-teal-600 to-emerald-700";

    return (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
            <div className={`bg-gradient-to-br ${panel} text-white p-6 md:p-7`}>
                <p className="text-xs font-bold uppercase tracking-widest text-white/80">
                    {settled ? "All settled up" : net < 0 ? "You owe overall" : "Owed to you overall"}
                </p>
                <p className="text-4xl font-black tracking-tight mt-2">{rupees(net)}</p>
                <p className="text-sm text-white/80 mt-1">
                    {settled ? `Nothing open ${context}.` : `Net, after what you owe and what you're owed, ${context}.`}
                </p>
            </div>
            <div className="p-6 md:p-7">
                <div className="h-4 w-full rounded-full bg-slate-100 overflow-hidden flex" role="img"
                    aria-label={`Owed to you ${rupees(owedToYou)}, you owe ${rupees(youOwe)}`}>
                    {owedToYou > 0 && <div className="h-full bg-emerald-500" style={{ width: `${(owedToYou / base) * 100}%` }} />}
                    {youOwe > 0 && <div className="h-full bg-rose-500" style={{ width: `${(youOwe / base) * 100}%` }} />}
                </div>
                <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <Stat dot="bg-emerald-500" label="Owed to you" value={rupees(owedToYou)} caption={owedCaption} />
                    <Stat dot="bg-rose-500" label="You owe" value={rupees(youOwe)} caption={oweCaption} tone={youOwe > 0 ? "text-rose-600" : undefined} />
                    <Stat
                        dot={settled ? "bg-slate-300" : net < 0 ? "bg-rose-500" : "bg-teal-600"}
                        label="Net"
                        value={settled ? "₹0" : `${net < 0 ? "−" : "+"}${rupees(net)}`}
                        caption={settled ? "Everyone is square." : net < 0 ? "You owe more than you're owed." : "You're owed more than you owe."}
                        tone={net < 0 && !settled ? "text-rose-600" : undefined}
                    />
                </div>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

const AVATAR_COLORS = ["bg-teal-600", "bg-indigo-500", "bg-amber-500", "bg-rose-500", "bg-sky-600", "bg-emerald-600", "bg-violet-500", "bg-orange-500"];

function colorFor(seed: string) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
    return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}

export function PersonAvatar({ name, avatar, seed, size = "md" }: { name: string; avatar?: string; seed: string; size?: "sm" | "md" | "lg" }) {
    const dims = size === "lg" ? "w-16 h-16 text-2xl" : size === "sm" ? "w-9 h-9 text-sm" : "w-12 h-12 text-lg";
    const a = (avatar || "").trim();
    if (/^https?:\/\//i.test(a)) {
        return (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a} alt="" className={`${dims} rounded-2xl object-cover shrink-0 ring-2 ring-white shadow-sm`} />
        );
    }
    // Short non-letter avatars are emoji the app stored; the default "👤" is not useful.
    const emoji = a && a !== "👤" && a.length <= 4 && !/[A-Za-z0-9]/.test(a) ? a : null;
    const initial = (name.replace(/[^A-Za-z\u0900-\u097F]/g, "").charAt(0) || "#").toUpperCase();
    return (
        <div className={`${dims} ${emoji ? "bg-slate-100" : colorFor(seed)} rounded-2xl flex items-center justify-center text-white font-bold shrink-0 ring-2 ring-white shadow-sm`}>
            {emoji ?? initial}
        </div>
    );
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

export function LoadingBlock({ label }: { label: string }) {
    return (
        <div className="py-24 flex items-center justify-center">
            <div className="text-center">
                <Loader2 className="w-10 h-10 text-teal-600 animate-spin mx-auto mb-4" />
                <p className="text-slate-500 font-medium text-sm">{label}</p>
            </div>
        </div>
    );
}

export function Notice({ text }: { text: string }) {
    return (
        <div className="flex items-start gap-3 bg-amber-50 border border-amber-100 text-amber-800 rounded-2xl px-4 py-3 text-sm">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {text}
        </div>
    );
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry: () => void }) {
    return (
        <div className="bg-white rounded-3xl border border-slate-200 py-16 px-6 text-center">
            <AlertCircle className="w-8 h-8 text-rose-500 mx-auto mb-3" />
            <p className="font-bold text-slate-900">{message}</p>
            <button onClick={onRetry} className="mt-4 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold">
                Try again
            </button>
        </div>
    );
}

export function MiniStat({ label, value, caption, tone }: { label: string; value: string; caption: string; tone?: string }) {
    return (
        <div>
            <p className="text-xs font-semibold text-slate-500">{label}</p>
            <p className={`text-xl font-bold mt-0.5 ${tone || "text-slate-900"}`}>{value}</p>
            <p className="text-xs text-slate-400 mt-0.5 leading-snug">{caption}</p>
        </div>
    );
}

export function BackLink({ href, label }: { href: string; label: string }) {
    return (
        <Link href={href} className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-teal-700">
            <ArrowLeft className="w-4 h-4" /> {label}
        </Link>
    );
}

export function AppCta({ text }: { text: string }) {
    return (
        <div className="bg-slate-900 text-white rounded-3xl p-5 md:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
                <div className="p-2.5 rounded-xl bg-white/10 shrink-0">
                    <Smartphone className="w-5 h-5 text-teal-300" />
                </div>
                <div>
                    <p className="font-bold">{text}</p>
                    <p className="text-sm text-white/70 mt-0.5">Adding splits and settling up happen in the Fiinny app for now. Balances here update from the same records.</p>
                </div>
            </div>
            <Link href="/download" className="shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-900 text-sm font-bold transition-colors">
                <Download className="w-4 h-4" /> Get the app
            </Link>
        </div>
    );
}

/** Small dialog for actions that only exist in the app (add friend, create group). */
export function AppOnlyDialog({ open, onClose, title, body }: { open: boolean; onClose: () => void; title: string; body: string }) {
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open, onClose]);

    if (!open) return null;
    return (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-slate-900/40" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-labelledby="app-only-title"
                className="w-full max-w-sm bg-white rounded-3xl shadow-xl p-6" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-start justify-between gap-4">
                    <div className="p-3 rounded-2xl bg-teal-50 text-teal-700">
                        <Smartphone className="w-6 h-6" />
                    </div>
                    <button onClick={onClose} className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100" aria-label="Close">
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <h2 id="app-only-title" className="text-lg font-bold text-slate-900 mt-4">{title}</h2>
                <p className="text-sm text-slate-500 mt-2 leading-relaxed">{body}</p>
                <div className="mt-6 flex gap-3">
                    <Link href="/download" className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#00796b] hover:bg-[#00695c] text-white text-sm font-bold transition-colors">
                        <Download className="w-4 h-4" /> Get the app
                    </Link>
                    <button onClick={onClose} className="px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50">
                        Not now
                    </button>
                </div>
            </div>
        </div>
    );
}
