"use client";

import { useState, useEffect, type ReactNode } from "react";
import Link from "next/link";
import {
    Loader2, Users, ArrowLeft, TrendingUp, Share2, Plus,
    Plane, Home
} from "lucide-react";

// Groups are not loaded on the web yet. This used to be a hard-coded sample
// list (fake groups, members and balances) shown to every user as if real.
const groupsList: { id: string; name: string; members: string; oweText: string; type: string; color: string; icon: ReactNode }[] = [];

export default function GroupsPage() {
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        const timer = setTimeout(() => setIsLoading(false), 500);
        return () => clearTimeout(timer);
    }, []);

    if (isLoading) {
        return (
            <div className="py-24 flex items-center justify-center">
                <Loader2 className="w-8 h-8 text-teal-600 animate-spin" />
            </div>
        );
    }

    // Header + sidebar come from app/dashboard/layout.tsx (DashboardShell).
    return (
        <div className="font-sans text-slate-900">
            <div className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden min-h-[600px]">

                {/* Header */}
                <div className="p-6 md:p-8 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                        <Link href="/dashboard" className="md:hidden p-2 -ml-2 hover:bg-slate-50 rounded-full">
                            <ArrowLeft className="w-6 h-6 text-slate-600" />
                        </Link>
                        <div>
                            <h2 className="text-2xl font-bold text-slate-900">Social</h2>
                            <p className="text-sm text-slate-500">Manage your groups and expenses</p>
                        </div>
                    </div>

                    {/* Tabs */}
                    <div className="flex bg-slate-100 p-1.5 rounded-xl self-start md:self-auto">
                        <Link href="/dashboard/friends">
                            <button className="px-6 py-2 text-slate-500 hover:text-slate-900 rounded-lg font-medium text-sm transition-colors">
                                Friends
                            </button>
                        </Link>
                        <button className="px-6 py-2 bg-white text-slate-900 shadow-sm rounded-lg font-bold text-sm transition-all">
                            Groups
                        </button>
                    </div>
                </div>

                {/* List Section */}
                <div className="p-6 md:p-8">
                    <div className="flex justify-between items-center mb-6">
                        <h3 className="text-lg font-bold text-slate-900">Your Groups ({groupsList.length})</h3>
                        <button className="flex items-center gap-2 px-5 py-2.5 bg-[#00796b] text-white rounded-xl font-bold hover:bg-[#00695c] transition-all shadow-lg shadow-teal-900/10 active:scale-95">
                            <Plus className="w-5 h-5" />
                            <span className="hidden sm:inline">Create Group</span>
                        </button>
                    </div>

                    {groupsList.length === 0 && (
                        <div className="flex flex-col items-center justify-center py-24 text-center bg-slate-50/50 rounded-3xl border border-dashed border-slate-200">
                            <Users className="w-8 h-8 text-slate-300 mb-4" />
                            <h3 className="text-lg font-bold text-slate-900">Groups live in the Fiinny app</h3>
                            <p className="text-slate-500 max-w-xs mx-auto mt-2 text-sm">
                                Create groups for trips, flats and teams in the mobile app. They will show here on the web soon.
                            </p>
                            <Link href="/download" className="mt-4 px-4 py-2 rounded-xl bg-teal-600 text-white text-sm font-semibold">
                                Get the app
                            </Link>
                        </div>
                    )}

                    {/* GROUPS LIST */}
                    <div className="grid gap-3">
                        {groupsList.map((group) => (
                            <Link
                                key={group.id}
                                // 👇 IMPORTANT: Link ab 'group' (singular) folder par point kar raha hai
                                href={`/dashboard/group/${group.id}`}
                                className="group block bg-white border border-slate-100 rounded-2xl p-4 hover:border-teal-500/30 hover:shadow-md hover:shadow-teal-900/5 transition-all duration-300 cursor-pointer"
                            >
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-4">
                                        {/* Group Icon */}
                                        <div className={`w-14 h-14 ${group.color} rounded-2xl flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform duration-300`}>
                                            {group.icon}
                                        </div>

                                        {/* Details */}
                                        <div>
                                            <h4 className="text-base font-bold text-slate-900 group-hover:text-[#00796b] transition-colors">
                                                {group.name}
                                            </h4>
                                            <div className="flex items-center gap-2 text-sm text-slate-400 font-medium mt-0.5">
                                                <Users className="w-3 h-3" />
                                                <span>{group.members}</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Balance Info */}
                                    <div className="text-right">
                                        <p className={`text-sm font-bold ${group.oweText.includes("owes you") ? "text-teal-600" : group.oweText.includes("Settled") ? "text-slate-400" : "text-orange-500"}`}>
                                            {group.oweText}
                                        </p>
                                        <div className="flex justify-end mt-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                            <ArrowLeft className="w-4 h-4 text-slate-400 rotate-180" />
                                        </div>
                                    </div>
                                </div>
                            </Link>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
