"use client";

import { motion } from "framer-motion";
import Link from "next/link";
import { FileText, Tag, Download, ArrowRight, Clock } from "lucide-react";

export default function TaxAutopilotWeb() {
    return (
        <div className="min-h-screen bg-slate-50 font-sans selection:bg-teal-100 selection:text-teal-900 border-t-4 border-teal-500">

            {/* Navigation Bar */}
            <nav className="fixed top-0 left-0 right-0 py-4 px-6 md:px-12 bg-white/80 backdrop-blur-md border-b border-slate-200 z-50 flex justify-between items-center">
                <Link href="/" className="font-black text-2xl text-slate-900 tracking-tight flex items-center gap-2">
                    Fiinny <span className="bg-teal-100 text-teal-800 text-xs px-2 py-1 rounded-md uppercase tracking-widest font-bold hidden sm:inline-block">Tax Autopilot</span>
                </Link>
                <Link href="/" className="text-sm font-bold text-slate-500 hover:text-slate-900 transition-colors">
                    Back to Main
                </Link>
            </nav>

            <main className="pt-32 pb-24 max-w-4xl mx-auto px-4 sm:px-6">
                <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="max-w-4xl mx-auto w-full"
                >
                    <div className="text-center mb-12">
                        <div className="inline-flex items-center gap-2 px-3 py-1 bg-yellow-100 text-yellow-800 rounded-full text-xs font-black uppercase tracking-widest mb-6">
                            <Clock className="w-4 h-4" /> Coming soon
                        </div>
                        <h1 className="text-4xl md:text-5xl font-black text-slate-900 mb-4 tracking-tight">Tax Autopilot is coming soon</h1>
                        <p className="text-lg text-slate-500 font-medium max-w-2xl mx-auto">
                            We&apos;re building tax planning into Fiinny. It isn&apos;t available yet, and Fiinny does not file tax returns today.
                        </p>
                    </div>

                    {/* What you can do today */}
                    <div className="flex flex-col md:flex-row justify-between items-start gap-8 mb-16 relative max-w-3xl mx-auto">
                        {/* Connecting Line for Desktop */}
                        <div className="hidden md:block absolute top-[24px] left-[15%] right-[15%] h-[2px] bg-slate-200 border-t-2 border-dashed border-slate-300 z-0"></div>

                        <div className="relative z-10 flex flex-col items-center text-center flex-1">
                            <div className="w-12 h-12 rounded-full bg-white border-4 border-slate-100 text-teal-600 font-bold text-lg flex items-center justify-center mb-4 shadow-sm">
                                <FileText className="w-5 h-5" />
                            </div>
                            <h3 className="font-bold text-slate-900 mb-2">Track your expenses</h3>
                            <p className="text-sm text-slate-500 leading-relaxed max-w-[200px]">Fiinny picks up expenses from your bank SMS and email, or you can add them yourself.</p>
                        </div>

                        <div className="relative z-10 flex flex-col items-center text-center flex-1">
                            <div className="w-12 h-12 rounded-full bg-white border-4 border-slate-100 text-teal-600 font-bold text-lg flex items-center justify-center mb-4 shadow-sm">
                                <Tag className="w-5 h-5" />
                            </div>
                            <h3 className="font-bold text-slate-900 mb-2">Tag them for tax time</h3>
                            <p className="text-sm text-slate-500 leading-relaxed max-w-[200px]">Tag rent, insurance, investments and other expenses you&apos;ll need at tax time.</p>
                        </div>

                        <div className="relative z-10 flex flex-col items-center text-center flex-1">
                            <div className="w-12 h-12 rounded-full bg-white border-4 border-slate-100 text-teal-600 font-bold text-lg flex items-center justify-center mb-4 shadow-sm">
                                <Download className="w-5 h-5" />
                            </div>
                            <h3 className="font-bold text-slate-900 mb-2">Export for your CA</h3>
                            <p className="text-sm text-slate-500 leading-relaxed max-w-[200px]">With Fiinny Premium, export them as CSV or PDF and share them with your CA.</p>
                        </div>
                    </div>

                    <div className="bg-white rounded-[2rem] p-8 md:p-10 shadow-xl shadow-slate-200 border border-slate-100 max-w-xl mx-auto text-center">
                        <h2 className="text-2xl font-black text-slate-900 mb-3 tracking-tight">Get ready for tax time today</h2>
                        <p className="text-slate-500 font-medium mb-8">
                            Start tracking with the Fiinny app, or check whether you&apos;re overpaying on a loan with our free Loan Audit.
                        </p>
                        <div className="flex flex-col sm:flex-row gap-4 justify-center">
                            <Link
                                href="/download"
                                className="inline-flex items-center justify-center bg-slate-900 text-white font-bold text-lg px-8 py-4 rounded-xl hover:bg-slate-800 transition-colors shadow-lg shadow-slate-900/20"
                            >
                                Get the app
                                <ArrowRight className="w-5 h-5 ml-2" />
                            </Link>
                            <Link
                                href="/loan-audit"
                                className="inline-flex items-center justify-center bg-white text-slate-700 font-bold text-lg px-8 py-4 rounded-xl border border-slate-200 hover:bg-slate-50 hover:border-slate-300 transition-colors"
                            >
                                Free Loan Audit
                            </Link>
                        </div>
                    </div>
                </motion.div>
            </main>
        </div>
    );
}
