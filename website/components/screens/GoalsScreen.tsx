"use client";

import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Target, Calendar, Trash2, TrendingUp, CheckCircle2 } from "lucide-react";
import { GoalModel, GoalType, GoalStatus } from "@/lib/models/GoalModel";
import { format } from "date-fns";
import PrimaryButton from "@/components/widgets/PrimaryButton";
import CustomTextField from "@/components/widgets/CustomTextField";
import { deleteGoal, addGoal } from "@/lib/firestore";
import { useAuth } from "@/components/AuthProvider";
import { formatInr } from "@/lib/txDisplay";

function GoalStat({ dot, label, value, caption, danger }: { dot: string; label: string; value: string; caption: string; danger?: boolean }) {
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

interface GoalsScreenProps {
    goals: GoalModel[];
    loading: boolean;
}

export default function GoalsScreen({ goals, loading }: GoalsScreenProps) {
    const { user } = useAuth();
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [newGoal, setNewGoal] = useState<Partial<GoalModel>>({
        title: "",
        targetAmount: 0,
        savedAmount: 0,
        targetDate: new Date(),
        // type: "purchase",
        status: "active",
        goalType: "oneTime"
    });

    const handleAddGoal = async () => {
        const userId = user?.phoneNumber || user?.uid;
        if (!userId || !newGoal.title || !newGoal.targetAmount) return;

        try {
            const goal: GoalModel = {
                id: Date.now().toString(),
                title: newGoal.title,
                targetAmount: Number(newGoal.targetAmount),
                savedAmount: Number(newGoal.savedAmount || 0),
                targetDate: new Date(newGoal.targetDate || Date.now()),
                status: "active",
                goalType: "oneTime", // Default for simplified UI
                archived: false,
                createdAt: new Date()
            };

            await addGoal(userId, goal);
            setIsAddModalOpen(false);
            setNewGoal({
                title: "",
                targetAmount: 0,
                savedAmount: 0,
                targetDate: new Date(),
                status: "active",
                goalType: "oneTime"
            });
        } catch (error) {
            console.error("Error adding goal:", error);
            alert("Failed to add goal");
        }
    };

    const handleDelete = async (id: string) => {
        const userId = user?.phoneNumber || user?.uid;
        if (!userId || !confirm("Delete this goal?")) return;
        try {
            await deleteGoal(userId, id);
        } catch (error) {
            console.error("Error deleting goal:", error);
        }
    };

    return (
        <div className="p-6 max-w-7xl mx-auto space-y-8">
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold text-slate-900">Financial Goals</h1>
                    <p className="text-slate-500 mt-1">Track your savings and targets</p>
                </div>
                <PrimaryButton
                    onClick={() => setIsAddModalOpen(true)}
                    icon={<Plus className="w-5 h-5" />}
                >
                    New Goal
                </PrimaryButton>
            </div>

            {/* Summary: one bar for all goals (founder-dashboard style) */}
            {!loading && goals.length > 0 && (() => {
                const totalTarget = goals.reduce((s, g) => s + (g.targetAmount || 0), 0);
                const totalSaved = goals.reduce((s, g) => s + Math.min(g.savedAmount || 0, g.targetAmount || 0), 0);
                const reached = goals.filter(g => g.savedAmount >= g.targetAmount && g.targetAmount > 0).length;
                const late = goals.filter(g => g.savedAmount < g.targetAmount && g.targetDate && g.targetDate.getTime() < Date.now()).length;
                const pct = totalTarget > 0 ? (totalSaved / totalTarget) * 100 : 0;
                return (
                    <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
                        <div className="bg-gradient-to-br from-teal-600 to-emerald-700 text-white p-6 md:p-7">
                            <p className="text-xs font-bold uppercase tracking-widest text-white/80">Saved so far</p>
                            <p className="text-4xl font-black tracking-tight mt-2">₹{formatInr(totalSaved)}</p>
                            <p className="text-sm text-white/80 mt-1">of ₹{formatInr(totalTarget)} across {goals.length} goal{goals.length === 1 ? "" : "s"}</p>
                        </div>
                        <div className="p-6 md:p-7">
                            <p className="text-2xl font-black text-slate-900 tracking-tight">{Math.round(pct)}% of the way there</p>
                            <div className="mt-4 h-4 w-full rounded-full bg-slate-100 overflow-hidden" role="img" aria-label={`${Math.round(pct)} percent saved`}>
                                <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.max(pct, totalSaved > 0 ? 1.5 : 0)}%` }} />
                            </div>
                            <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <GoalStat dot="bg-emerald-500" label="Saved" value={`₹${formatInr(totalSaved)}`} caption="Put aside towards your goals." />
                                <GoalStat dot="bg-slate-300" label="To go" value={`₹${formatInr(Math.max(totalTarget - totalSaved, 0))}`} caption="Still needed to reach every goal." />
                                <GoalStat dot={late ? "bg-rose-500" : "bg-amber-400"} label={late ? "Past deadline" : "Reached"}
                                    value={late ? `${late}` : `${reached}`}
                                    caption={late ? "Goals whose date passed before they were reached." : "Goals you have fully saved for."} danger={late > 0} />
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Goals Grid */}
            {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-48 bg-slate-100 rounded-3xl animate-pulse" />
                    ))}
                </div>
            ) : goals.length === 0 ? (
                <div className="text-center py-20 bg-white rounded-3xl border border-dashed border-slate-200">
                    <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-4">
                        <Target className="w-8 h-8 text-slate-400" />
                    </div>
                    <h3 className="text-lg font-semibold text-slate-900">No goals yet</h3>
                    <p className="text-slate-500 max-w-sm mx-auto mt-2">
                        Set financial targets and track your progress.
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {goals.map((goal) => {
                        const progress = goal.targetAmount > 0 ? Math.min(100, (goal.savedAmount / goal.targetAmount) * 100) : 0;
                        const isCompleted = goal.targetAmount > 0 && goal.savedAmount >= goal.targetAmount;
                        const toGo = Math.max(goal.targetAmount - goal.savedAmount, 0);
                        const due = goal.targetDate ? goal.targetDate.getTime() : null;
                        const isLate = !isCompleted && due !== null && due < Date.now();
                        const monthsLeft = due ? Math.max(1, Math.ceil((due - Date.now()) / (30.44 * 86_400_000))) : null;
                        const perMonth = !isCompleted && !isLate && monthsLeft ? toGo / monthsLeft : null;

                        return (
                            <motion.div
                                key={goal.id}
                                layout
                                initial={{ opacity: 0, scale: 0.95 }}
                                animate={{ opacity: 1, scale: 1 }}
                                className="bg-white p-6 rounded-3xl shadow-sm border border-slate-100 relative overflow-hidden group"
                            >
                                <div className="flex justify-between items-start mb-4">
                                    <div className="flex items-center gap-3">
                                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${isCompleted ? "bg-emerald-100 text-emerald-600" : "bg-blue-100 text-blue-600"}`}>
                                            {isCompleted ? <CheckCircle2 className="w-5 h-5" /> : <Target className="w-5 h-5" />}
                                        </div>
                                        <div>
                                            <h3 className="font-bold text-slate-900">{goal.title}</h3>
                                            <div className="flex items-center gap-1 text-xs text-slate-500">
                                                <Calendar className="w-3 h-3" />
                                                <span>{goal.targetDate ? format(goal.targetDate, "MMM d, yyyy") : "No date"}</span>
                                            </div>
                                        </div>
                                    </div>
                                    <button
                                        onClick={() => handleDelete(goal.id)}
                                        className="text-slate-300 hover:text-red-500 transition-colors p-1"
                                    >
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </div>

                                <div className="space-y-3">
                                    <div className="flex items-baseline justify-between gap-2">
                                        <p className="text-2xl font-black text-slate-900 tracking-tight">₹{formatInr(goal.savedAmount)}</p>
                                        <p className="text-sm text-slate-400">of ₹{formatInr(goal.targetAmount)}</p>
                                    </div>

                                    {/* Progress Bar */}
                                    <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                                        <div
                                            className={`h-full rounded-full transition-all duration-500 ${isCompleted ? "bg-emerald-500" : isLate ? "bg-rose-400" : "bg-teal-500"}`}
                                            style={{ width: `${Math.max(progress, goal.savedAmount > 0 ? 2 : 0)}%` }}
                                        />
                                    </div>
                                    <div className="flex justify-between gap-2 text-xs font-semibold">
                                        <span className={isCompleted ? "text-emerald-600" : isLate ? "text-rose-600" : "text-teal-700"}>
                                            {Math.round(progress)}% saved
                                        </span>
                                        <span className="text-slate-500">
                                            {isCompleted ? "Goal reached 🎉" : `₹${formatInr(toGo)} to go`}
                                        </span>
                                    </div>
                                    {/* What to do next, in plain words */}
                                    {!isCompleted && (
                                        <p className={`text-xs rounded-xl px-3 py-2 ${isLate ? "bg-rose-50 text-rose-700" : "bg-slate-50 text-slate-600"}`}>
                                            {isLate
                                                ? `Deadline passed on ${format(goal.targetDate, "d MMM yyyy")}. Pick a new date or a smaller target.`
                                                : perMonth !== null
                                                    ? `Save ₹${formatInr(Math.ceil(perMonth))} a month to reach it by ${format(goal.targetDate, "d MMM yyyy")}.`
                                                    : "Add a target date to see how much to save each month."}
                                        </p>
                                    )}
                                </div>
                            </motion.div>
                        );
                    })}
                </div>
            )}

            {/* Add Goal Modal */}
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
                            <h2 className="text-xl font-bold text-slate-900 mb-6">New Financial Goal</h2>
                            <div className="space-y-4">
                                <CustomTextField
                                    label="Goal Title"
                                    value={newGoal.title || ""}
                                    onChange={(e) => setNewGoal({ ...newGoal, title: e.target.value })}
                                    placeholder="e.g. New Car, Vacation"
                                />

                                <div className="grid grid-cols-2 gap-4">
                                    <CustomTextField
                                        label="Target Amount"
                                        type="number"
                                        value={newGoal.targetAmount?.toString() || ""}
                                        onChange={(e) => setNewGoal({ ...newGoal, targetAmount: Number(e.target.value) })}
                                        placeholder="0"
                                    />
                                    <CustomTextField
                                        label="Already Saved"
                                        type="number"
                                        value={newGoal.savedAmount?.toString() || ""}
                                        onChange={(e) => setNewGoal({ ...newGoal, savedAmount: Number(e.target.value) })}
                                        placeholder="0"
                                    />
                                </div>

                                <CustomTextField
                                    label="Target Date"
                                    type="date"
                                    value={newGoal.targetDate ? format(newGoal.targetDate, "yyyy-MM-dd") : ""}
                                    onChange={(e) => setNewGoal({ ...newGoal, targetDate: new Date(e.target.value) })}
                                />
                                <div className="pt-4 flex gap-3">
                                    <button
                                        onClick={() => setIsAddModalOpen(false)}
                                        className="flex-1 py-3 text-slate-600 font-medium hover:bg-slate-50 rounded-xl transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <div className="flex-1">
                                        <PrimaryButton onClick={handleAddGoal} className="w-full">
                                            Save Goal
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
