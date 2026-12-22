"use client";

import { createContext, Suspense, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { signOut } from "firebase/auth";
import {
    TrendingUp,
    CreditCard,
    Target,
    PieChart,
    Users,
    Share2,
    FileText,
    User,
    Play,
    AlertCircle,
    HelpCircle,
    LogOut,
    ChevronDown,
    Star,
    Home,
} from "lucide-react";
import { auth } from "@/lib/firebase";
import { useAuth } from "@/components/AuthProvider";

// ---------------------------------------------------------------------------
// Tabs that live inside /dashboard (selected with ?tab=...)
// ---------------------------------------------------------------------------

export const DASHBOARD_TABS = ["overview", "transactions", "goals", "portfolio", "loans", "tax", "profile"] as const;
export type DashboardTab = (typeof DASHBOARD_TABS)[number];

export function parseDashboardTab(value: string | null | undefined): DashboardTab {
    return (DASHBOARD_TABS as readonly string[]).includes(value || "") ? (value as DashboardTab) : "overview";
}

export function dashboardTabHref(tab: DashboardTab): string {
    return tab === "overview" ? "/dashboard" : `/dashboard?tab=${tab}`;
}

// ---------------------------------------------------------------------------
// Sidebar stats (Active Subs / Hidden Fee cards), published by pages that
// already load expenses so the shell does not read Firestore itself.
// ---------------------------------------------------------------------------

export interface SidebarStats {
    monthlySubTotal: number;
    subNames: string[];
    forexMarkup: number;
}

const SUB_KEYWORDS = ["netflix", "spotify", "amazon", "prime", "youtube", "hotstar", "jio", "apple", "google", "microsoft", "adobe", "canva", "slack", "zoom", "notion", "dropbox", "claude", "openai", "subscription", "plan", "premium"];

/** Subscription + forex-markup detection used by the sidebar cards. */
export function computeSidebarStats(
    expenses: { amount: number; date: Date; category?: string; fx?: Record<string, any>; [k: string]: any }[],
    baseCurrency: string = "INR"
): SidebarStats {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 35);

    const recentSubs = expenses.filter((e) => {
        const name = (e.description || e.category || "").toLowerCase();
        return e.date >= cutoff && SUB_KEYWORDS.some((k) => name.includes(k));
    });
    const subTotal = recentSubs.reduce((s, e) => s + e.amount, 0);
    const subNames = [...new Set(recentSubs.map((e) => {
        const name = e.description || e.category || "Subscription";
        return name.charAt(0).toUpperCase() + name.slice(1, 12);
    }))].slice(0, 3);

    const forexTxs = expenses.filter((e) => {
        const desc = (e.description || "").toLowerCase();
        const isIntl = e.fx?.currency && e.fx.currency !== baseCurrency;
        const hasForexWord = desc.includes("forex") || desc.includes("currency") || desc.includes("international") || desc.includes("foreign");
        return isIntl || hasForexWord;
    });
    // Estimate ~2.5% forex markup on international transactions
    const forexMarkup = Math.round(forexTxs.reduce((s, e) => s + e.amount * 0.025, 0));

    return { monthlySubTotal: Math.round(subTotal), subNames, forexMarkup };
}

interface DashboardShellContextValue {
    sidebarStats: SidebarStats | null;
    setSidebarStats: (stats: SidebarStats | null) => void;
}

const DashboardShellContext = createContext<DashboardShellContextValue>({
    sidebarStats: null,
    setSidebarStats: () => { },
});

export const useDashboardShell = () => useContext(DashboardShellContext);

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

type NavItem = {
    key: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    href: string;
    badge?: string;
    isActive: (path: string, tab: DashboardTab | null) => boolean;
};

const onTab = (t: DashboardTab) => (path: string, tab: DashboardTab | null) => path === "/dashboard" && tab === t;

const NAV_ITEMS: NavItem[] = [
    { key: "overview", label: "Overview", icon: TrendingUp, href: dashboardTabHref("overview"), isActive: onTab("overview") },
    {
        key: "transactions", label: "Transactions", icon: CreditCard, href: dashboardTabHref("transactions"),
        isActive: (p, t) => onTab("transactions")(p, t) || p.startsWith("/dashboard/transactions"),
    },
    { key: "goals", label: "Goals", icon: Target, href: dashboardTabHref("goals"), isActive: onTab("goals") },
    {
        key: "portfolio", label: "Portfolio", icon: PieChart, href: dashboardTabHref("portfolio"),
        isActive: (p, t) => onTab("portfolio")(p, t) || p.startsWith("/dashboard/analytics"),
    },
    { key: "loans", label: "Loans", icon: CreditCard, href: dashboardTabHref("loans"), isActive: onTab("loans") },
    {
        key: "friends", label: "Friends", icon: Users, href: "/dashboard/friends",
        isActive: (p) => p.startsWith("/dashboard/friends") || p.startsWith("/dashboard/group"),
    },
    { key: "sharing", label: "Partner Sharing", icon: Share2, href: "/dashboard/sharing", isActive: (p) => p.startsWith("/dashboard/sharing") },
    { key: "tax", label: "Tax", icon: FileText, href: dashboardTabHref("tax"), badge: "Soon", isActive: onTab("tax") },
    { key: "profile", label: "Profile", icon: User, href: dashboardTabHref("profile"), isActive: onTab("profile") },
];

function normalizePath(pathname: string | null): string {
    const p = (pathname || "/").replace(/\/+$/, "");
    return p || "/";
}

function SidebarCards({ stats }: { stats: SidebarStats | null }) {
    return (
        <div className="pt-4 mt-4 border-t border-slate-100">
            <Link href="/dashboard/subscription">
                <div className="w-full bg-slate-900 rounded-xl p-4 cursor-pointer hover:shadow-lg transition-all group relative overflow-hidden">
                    <div className="absolute top-0 right-0 w-24 h-24 bg-teal-500/20 rounded-full blur-2xl -translate-y-1/2 translate-x-1/2" />
                    <div className="relative z-10">
                        <div className="flex items-center gap-2 text-teal-400 mb-2">
                            <Play className="w-4 h-4 fill-current" />
                            <span className="text-xs font-bold tracking-wider">ACTIVE SUBS</span>
                        </div>
                        {stats ? (
                            <>
                                <div className="flex items-baseline gap-1 text-white mb-1">
                                    <span className="text-2xl font-bold">₹{stats.monthlySubTotal.toLocaleString("en-IN")}</span>
                                    <span className="text-xs text-slate-400">/mo</span>
                                </div>
                                <p className="text-xs text-slate-400">
                                    {stats.subNames.length > 0
                                        ? stats.subNames.slice(0, 2).join(", ") + (stats.subNames.length > 2 ? ` +${stats.subNames.length - 2}` : "")
                                        : "No subscriptions detected"}
                                </p>
                            </>
                        ) : (
                            <p className="text-xs text-slate-400">Detected from your expenses on the Overview</p>
                        )}
                    </div>
                </div>
            </Link>

            {/* Forex markup alert — only when real international transactions exist */}
            {stats && stats.forexMarkup > 0 && (
                <div className="mt-3 bg-red-50 border border-red-100 rounded-xl p-3 flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-red-500 shrink-0" />
                    <div>
                        <p className="text-xs font-bold text-red-700">Hidden Fee Detected</p>
                        <p className="text-[10px] text-red-600 leading-tight">Est. Forex Markup of ~₹{stats.forexMarkup.toLocaleString("en-IN")} on intl transactions.</p>
                    </div>
                </div>
            )}
        </div>
    );
}

function DashboardSidebar({ tab }: { tab: DashboardTab | null }) {
    const path = normalizePath(usePathname());
    const { sidebarStats } = useDashboardShell();
    const mobileNavRef = useRef<HTMLDivElement>(null);
    const activeKey = NAV_ITEMS.find((item) => item.isActive(path, tab))?.key;

    // Keep the active pill visible in the horizontal mobile nav.
    useEffect(() => {
        const nav = mobileNavRef.current;
        const el = nav?.querySelector<HTMLElement>(`[data-nav="${activeKey}"]`);
        if (nav && el) nav.scrollLeft = el.offsetLeft - nav.clientWidth / 2 + el.clientWidth / 2;
    }, [activeKey]);

    return (
        <>
            {/* Mobile: horizontal scrollable nav */}
            <div ref={mobileNavRef} className="lg:hidden flex gap-2 overflow-x-auto scrollbar-hide -mx-4 px-4 pb-1">
                {NAV_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const active = item.key === activeKey;
                    return (
                        <Link
                            key={item.key}
                            href={item.href}
                            data-nav={item.key}
                            aria-current={active ? "page" : undefined}
                            className={`shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-sm border transition-colors ${active
                                ? "bg-teal-50 text-teal-700 border-teal-200 font-bold"
                                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                                }`}
                        >
                            <Icon className="w-4 h-4" />
                            <span>{item.label}</span>
                            {item.badge && (
                                <span className="text-[9px] font-bold uppercase tracking-wider bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">{item.badge}</span>
                            )}
                        </Link>
                    );
                })}
            </div>

            {/* Desktop: sticky vertical sidebar */}
            <div className="hidden lg:block bg-white rounded-2xl shadow-sm border border-slate-200 p-4 sticky top-24">
                <nav className="space-y-2">
                    {NAV_ITEMS.map((item) => {
                        const Icon = item.icon;
                        const active = item.key === activeKey;
                        return (
                            <Link
                                key={item.key}
                                href={item.href}
                                aria-current={active ? "page" : undefined}
                                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-colors ${active ? "bg-teal-50 text-teal-700 font-bold" : "text-slate-600 hover:bg-slate-50"}`}
                            >
                                <Icon className="w-5 h-5" />
                                <span>{item.label}</span>
                                {item.badge && (
                                    <span className="ml-auto text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">{item.badge}</span>
                                )}
                            </Link>
                        );
                    })}
                </nav>
                <SidebarCards stats={sidebarStats} />
            </div>
        </>
    );
}

function DashboardSidebarFromUrl() {
    const searchParams = useSearchParams();
    return <DashboardSidebar tab={parseDashboardTab(searchParams.get("tab"))} />;
}

// ---------------------------------------------------------------------------
// App header (replaces the marketing navbar inside the dashboard)
// ---------------------------------------------------------------------------

function ProfileMenu() {
    const { user } = useAuth();
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const onClick = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
        };
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
        document.addEventListener("mousedown", onClick);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onClick);
            document.removeEventListener("keydown", onKey);
        };
    }, [open]);

    if (!user) return null;

    const identity = user.displayName || user.phoneNumber || user.email || "Your account";
    const initial = (user.displayName || user.email || "U").charAt(0).toUpperCase();

    const handleSignOut = async () => {
        setOpen(false);
        try {
            await signOut(auth);
        } catch (error) {
            console.error("Sign out failed:", error);
        }
        router.push("/login");
    };

    const itemClass = "w-full flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors text-left";

    return (
        <div className="relative" ref={menuRef}>
            <button
                onClick={() => setOpen((o) => !o)}
                className="flex items-center gap-1.5 rounded-full p-0.5 pr-2 hover:bg-slate-100 transition-colors"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label="Account menu"
            >
                {user.photoURL ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={user.photoURL} alt="" className="w-8 h-8 rounded-full border-2 border-white shadow-sm object-cover" />
                ) : (
                    <div className="w-8 h-8 rounded-full bg-teal-600 text-white flex items-center justify-center font-bold text-xs ring-2 ring-white">
                        {initial}
                    </div>
                )}
                <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`} />
            </button>

            {open && (
                <div role="menu" className="absolute right-0 mt-2 w-60 bg-white rounded-2xl shadow-xl shadow-slate-900/10 border border-slate-100 py-2 z-50">
                    <div className="px-4 py-2 border-b border-slate-100 mb-1">
                        <p className="text-xs text-slate-400">Signed in as</p>
                        <p className="text-sm font-semibold text-slate-900 truncate">{identity}</p>
                    </div>
                    <Link href={dashboardTabHref("profile")} onClick={() => setOpen(false)} className={itemClass} role="menuitem">
                        <User className="w-4 h-4 text-slate-400" /> Profile
                    </Link>
                    <Link href="/dashboard/subscription" onClick={() => setOpen(false)} className={itemClass} role="menuitem">
                        <Star className="w-4 h-4 text-slate-400" /> Plan &amp; billing
                    </Link>
                    <Link href="/support" onClick={() => setOpen(false)} className={itemClass} role="menuitem">
                        <HelpCircle className="w-4 h-4 text-slate-400" /> Help &amp; support
                    </Link>
                    <Link href="/" onClick={() => setOpen(false)} className={itemClass} role="menuitem">
                        <Home className="w-4 h-4 text-slate-400" /> fiinny.com
                    </Link>
                    <div className="border-t border-slate-100 mt-1 pt-1">
                        <button onClick={handleSignOut} className={`${itemClass} text-red-600 hover:bg-red-50`} role="menuitem">
                            <LogOut className="w-4 h-4" /> Sign out
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

function DashboardHeader() {
    return (
        <header className="fixed top-0 inset-x-0 z-40 h-16 bg-white/90 backdrop-blur-md border-b border-slate-200">
            <div className="container mx-auto px-4 h-full flex items-center justify-between">
                <Link href="/dashboard" className="flex items-center gap-2 group">
                    <div className="relative w-8 h-8 rounded-full overflow-hidden">
                        <Image src="/assets/images/logo_icon.png" alt="Fiinny" fill className="object-cover" />
                    </div>
                    <span className="text-xl font-black text-teal-950 tracking-tight group-hover:text-teal-700 transition-colors">Fiinny</span>
                </Link>
                <div className="flex items-center gap-2 sm:gap-4">
                    <Link
                        href="/support"
                        className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-sm font-semibold text-slate-600 hover:text-teal-700 hover:bg-slate-50 transition-colors"
                    >
                        <HelpCircle className="w-4 h-4" />
                        <span className="hidden sm:inline">Help</span>
                    </Link>
                    <ProfileMenu />
                </div>
            </div>
        </header>
    );
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

export default function DashboardShell({ children }: { children: React.ReactNode }) {
    const [sidebarStats, setSidebarStats] = useState<SidebarStats | null>(null);
    const ctx = useMemo(() => ({ sidebarStats, setSidebarStats }), [sidebarStats]);

    return (
        <DashboardShellContext.Provider value={ctx}>
            <div className="min-h-screen bg-slate-50 font-sans text-slate-900">
                <DashboardHeader />
                <div className="container mx-auto px-4 pt-24 pb-8">
                    <div className="flex flex-col lg:flex-row gap-6 lg:gap-8">
                        <aside className="w-full lg:w-64 flex-shrink-0">
                            <Suspense fallback={<DashboardSidebar tab={null} />}>
                                <DashboardSidebarFromUrl />
                            </Suspense>
                        </aside>
                        <main className="flex-1 min-w-0">{children}</main>
                    </div>
                </div>
            </div>
        </DashboardShellContext.Provider>
    );
}
