"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, HandCoins, Calendar, Trash2, User, ArrowUpRight, ArrowDownLeft } from "lucide-react";
import { LoanModel, LoanType } from "@/lib/models/LoanModel";
import { format } from "date-fns";
import PrimaryButton from "@/components/widgets/PrimaryButton";
import CustomTextField from "@/components/widgets/CustomTextField";
import { deleteLoan, addLoan } from "@/lib/firestore";
import { useAuth } from "@/components/AuthProvider";
import { formatInr } from "@/lib/txDisplay";

function LoanStat({ dot, label, value, caption, danger }: { dot: string; label: string; value: string; caption: string; danger?: boolean }) {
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

interface LoansScreenProps {
    loans: LoanModel[];
    loading: boolean;
}

export default function LoansScreen({ loans, loading }: LoansScreenProps) {
    const { user } = useAuth();
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [newLoan, setNewLoan] = useState<Partial<LoanModel>>({
        title: "",
        totalAmount: 0,
        paidAmount: 0,
        dueDate: new Date(),
        type: "given",
        personName: ""
    });

    const handleAddLoan = async () => {
        const userId = user?.phoneNumber || user?.uid;
        if (!userId || !newLoan.title || !newLoan.totalAmount) return;

        try {
            const loan: LoanModel = {
                id: Date.now().toString(),
                title: newLoan.title,
                totalAmount: Number(newLoan.totalAmount),
                paidAmount: Number(newLoan.paidAmount || 0),
                dueDate: new Date(newLoan.dueDate || Date.now()),
                type: newLoan.type as LoanType || "given",
                personName: newLoan.personName || "Unknown",
                interestRate: 0,
                createdAt: new Date()
            };

            await addLoan(userId, loan);
            setIsAddModalOpen(false);
            setNewLoan({
                title: "",
                totalAmount: 0,
                paidAmount: 0,
                dueDate: new Date(),
                type: "given",
                personName: ""
            });
        } catch (error) {
            console.error("Error adding loan:", error);
            alert("Failed to add loan");
        }
    };

    const handleDelete = async (id: string) => {
        const userId = user?.phoneNumber || user?.uid;
        if (!userId || !confirm("Delete this loan?")) return;
        try {
            await deleteLoan(userId, id);
        } catch (error) {
            console.error("Error deleting loan:", error);
        }
    };

    return (
        <div className="p-6 max-w-7xl mx-auto space-y-8">
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold text-slate-900">Loans & Debts</h1>
                    <p className="text-slate-500 mt-1">Manage money you owe or are owed</p>
                </div>
                <PrimaryButton
                    onClick={() => setIsAddModalOpen(true)}
                    icon={<Plus className="w-5 h-5" />}
                >
                    New Loan
                </PrimaryButton>
            </div>

            {/* Summary: who owes whom (founder-dashboard style) */}
            {!loading && loans.length > 0 && (() => {
                const left = (l: LoanModel) => Math.max((l.totalAmount || l.amount || 0) - (l.paidAmount || 0), 0);
                const owedToYou = loans.filter(l => l.type === "given").reduce((s, l) => s + left(l), 0);
                const youOwe = loans.filter(l => l.type !== "given").reduce((s, l) => s + left(l), 0);
                const net = owedToYou - youOwe;
                const overdue = loans.filter(l => left(l) > 0 && l.dueDate && l.dueDate.getTime() < Date.now()).length;
                const base = Math.max(owedToYou + youOwe, 1);
                return (
                    <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
                        <div className={`bg-gradient-to-br ${net < 0 ? "from-rose-600 to-red-700" : "from-teal-600 to-emerald-700"} text-white p-6 md:p-7`}>
                            <p className="text-xs font-bold uppercase tracking-widest text-white/80">{net < 0 ? "You owe overall" : "Owed to you overall"}</p>
                            <p className="text-4xl font-black tracking-tight mt-2">₹{formatInr(Math.abs(net))}</p>
                            <p className="text-sm text-white/80 mt-1">after what you owe and what you are owed</p>
                        </div>
                        <div className="p-6 md:p-7">
                            <div className="h-4 w-full rounded-full bg-slate-100 overflow-hidden flex" role="img" aria-label="Owed to you versus you owe">
                                <div className="h-full bg-emerald-500" style={{ width: `${(owedToYou / base) * 100}%` }} />
                                <div className="h-full bg-rose-500" style={{ width: `${(youOwe / base) * 100}%` }} />
                            </div>
                            <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <LoanStat dot="bg-emerald-500" label="Owed to you" value={`₹${formatInr(owedToYou)}`} caption="Money you lent that hasn't come back yet." />
                                <LoanStat dot="bg-rose-500" label="You owe" value={`₹${formatInr(youOwe)}`} caption="Borrowed money and bank loans still to repay." />
                                <LoanStat dot={overdue ? "bg-rose-500" : "bg-slate-300"} label="Overdue" value={`${overdue}`}
                                    caption={overdue ? "Past their due date and not fully settled." : "Nothing past its due date."} danger={overdue > 0} />
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Loans Grid */}
            {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-48 bg-slate-100 rounded-3xl animate-pulse" />
                    ))}
                </div>
            ) : loans.length === 0 ? (
                <div className="text-center py-20 bg-white rounded-3xl border border-dashed border-slate-200">
                    <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-4">
                        <HandCoins className="w-8 h-8 text-slate-400" />
                    </div>
                    <h3 className="text-lg font-semibold text-slate-900">No loans yet</h3>
                    <p className="text-slate-500 max-w-sm mx-auto mt-2">
                        Keep track of borrowed and lent money easily.
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {loans.map((loan) => {
                        const isGiven = loan.type === "given";
                        const total = loan.totalAmount || loan.amount || 0;
                        const remaining = total - (loan.paidAmount || 0);
                        const isSettled = remaining <= 0;
                        const repaidPct = total > 0 ? Math.min(100, ((loan.paidAmount || 0) / total) * 100) : 0;
                        const isOverdue = !isSettled && !!loan.dueDate && loan.dueDate.getTime() < Date.now();
                        const kindLabel = isGiven ? "You lent" : loan.type === "bank" ? "Bank loan" : "You borrowed";

                        return (
                            <motion.div
                                key={loan.id}
                                layout
                                initial={{ opacity: 0, scale: 0.95 }}
                                animate={{ opacity: 1, scale: 1 }}
                                className="bg-white p-6 rounded-3xl shadow-sm border border-slate-100 relative overflow-hidden group"
                            >
                                <div className="flex justify-between items-start mb-4">
                                    <div className="flex items-center gap-3">
                                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${isGiven ? "bg-emerald-100 text-emerald-600" : "bg-rose-100 text-rose-600"}`}>
                                            {isGiven ? <ArrowUpRight className="w-5 h-5" /> : <ArrowDownLeft className="w-5 h-5" />}
                                        </div>
                                        <div>
                                            <h3 className="font-bold text-slate-900">{(loan.title || "").trim() || "Untitled loan"}</h3>
                                            {(loan.personName || loan.lenderName) && (
                                                <div className="flex items-center gap-1 text-xs text-slate-500">
                                                    <User className="w-3 h-3" />
                                                    <span>{loan.personName || loan.lenderName}</span>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                    <button
                                        onClick={() => handleDelete(loan.id)}
                                        className="text-slate-300 hover:text-red-500 transition-colors p-1"
                                    >
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </div>

                                <div className="space-y-3">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <p className={`text-2xl font-black tracking-tight ${isSettled ? "text-slate-400" : isGiven ? "text-emerald-600" : "text-rose-600"}`}>
                                            {isSettled ? "Settled" : `₹${formatInr(remaining)}`}
                                        </p>
                                        <p className="text-sm text-slate-400">{isSettled ? `₹${formatInr(total)} in all` : `left of ₹${formatInr(total)}`}</p>
                                    </div>

                                    {/* Repaid bar */}
                                    <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                                        <div className={`h-full rounded-full ${isSettled ? "bg-slate-300" : isGiven ? "bg-emerald-500" : "bg-rose-400"}`}
                                            style={{ width: `${Math.max(repaidPct, (loan.paidAmount || 0) > 0 ? 2 : 0)}%` }} />
                                    </div>
                                    <p className="text-xs text-slate-500">
                                        ₹{formatInr(loan.paidAmount || 0)} {isGiven ? "paid back to you" : "repaid"} · {Math.round(repaidPct)}%
                                    </p>

                                    <div className="flex items-center justify-between gap-2 text-xs">
                                        <div className={`flex items-center gap-2 p-2 rounded-lg ${isOverdue ? "bg-rose-50 text-rose-700 font-semibold" : "bg-slate-50 text-slate-500"}`}>
                                            <Calendar className="w-3 h-3" />
                                            <span>
                                                {isSettled
                                                    ? "Fully settled"
                                                    : loan.dueDate
                                                        ? `${isOverdue ? "Overdue since" : "Due"} ${format(loan.dueDate, "d MMM yyyy")}`
                                                        : "No due date"}
                                            </span>
                                        </div>
                                        <span className={`px-2 py-1 rounded-full font-medium ${isGiven ? "bg-emerald-50 text-emerald-600" : "bg-rose-50 text-rose-600"}`}>
                                            {kindLabel}
                                        </span>
                                    </div>
                                </div>
                            </motion.div>
                        );
                    })}
                </div>
            )}

            {/* Add Loan Modal */}
            <AnimatePresence>
                {isAddModalOpen && (
                    <>
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            onClick={() => setIsAddModalOpen(false)}
                            className="fixed inset-0 bg-black/20 backdrop-blur-sm z-50"
                        />
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95, y: 20 }}
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={{ opacity: 0, scale: 0.95, y: 20 }}
                            className="fixed inset-0 m-auto max-w-md h-fit bg-white rounded-3xl shadow-2xl z-50 p-6 overflow-hidden"
                        >
                            <h2 className="text-xl font-bold text-slate-900 mb-6">New Loan Record</h2>
                            <div className="space-y-4">
                                <div className="flex gap-2 p-1 bg-slate-100 rounded-xl mb-4">
                                    <button
                                        onClick={() => setNewLoan({ ...newLoan, type: "given" })}
                                        className={`flex-1 py-2 rounded-lg text-sm font-medium transition-all ${newLoan.type === "given" ? "bg-white shadow text-emerald-600" : "text-slate-500"}`}
                                    >
                                        I Lent Money
                                    </button>
                                    <button
                                        onClick={() => setNewLoan({ ...newLoan, type: "taken" })}
                                        className={`flex-1 py-2 rounded-lg text-sm font-medium transition-all ${newLoan.type === "taken" ? "bg-white shadow text-rose-600" : "text-slate-500"}`}
                                    >
                                        I Borrowed Money
                                    </button>
                                </div>

                                <CustomTextField
                                    label="Title / Reason"
                                    value={newLoan.title || ""}
                                    onChange={(e) => setNewLoan({ ...newLoan, title: e.target.value })}
                                    placeholder="e.g. Dinner Bill Split"
                                />
                                <CustomTextField
                                    label="Person Name"
                                    value={newLoan.personName || ""}
                                    onChange={(e) => setNewLoan({ ...newLoan, personName: e.target.value })}
                                    placeholder="e.g. John Doe"
                                />
                                <div className="grid grid-cols-2 gap-4">
                                    <CustomTextField
                                        label="Total Amount"
                                        type="number"
                                        value={newLoan.totalAmount?.toString() || ""}
                                        onChange={(e) => setNewLoan({ ...newLoan, totalAmount: Number(e.target.value) })}
                                        placeholder="0"
                                    />
                                    <CustomTextField
                                        label="Paid Back"
                                        type="number"
                                        value={newLoan.paidAmount?.toString() || ""}
                                        onChange={(e) => setNewLoan({ ...newLoan, paidAmount: Number(e.target.value) })}
                                        placeholder="0"
                                    />
                                </div>
                                <CustomTextField
                                    label="Due Date"
                                    type="date"
                                    value={newLoan.dueDate ? format(newLoan.dueDate, "yyyy-MM-dd") : ""}
                                    onChange={(e) => setNewLoan({ ...newLoan, dueDate: new Date(e.target.value) })}
                                />
                                <div className="pt-4 flex gap-3">
                                    <button
                                        onClick={() => setIsAddModalOpen(false)}
                                        className="flex-1 py-3 text-slate-600 font-medium hover:bg-slate-50 rounded-xl transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <div className="flex-1">
                                        <PrimaryButton onClick={handleAddLoan} className="w-full">
                                            Save Record
                                        </PrimaryButton>
                                    </div>
                                </div>
                            </div>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </div>
    );
}
