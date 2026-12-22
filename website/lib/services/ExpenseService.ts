import { db } from "@/lib/firebase";
import {
    collection,
    doc,
    getDocs,
    deleteDoc,
    query,
    orderBy,
    onSnapshot,
    setDoc,
    getDoc,
    writeBatch,
    limit,
    where
} from "firebase/firestore";
import { ExpenseItem, expenseConverter } from "@/lib/models/ExpenseItem";
import { copyTargets, SplitTx } from "@/lib/splitMath";

type Raw = Record<string, unknown>;

/** The money facts of a split: only the person who created it may change them. */
const SHARED_FIELDS = ["amount", "payerId", "friendIds", "customSplits", "groupId"];

/**
 * What a friend's copy carries. Card, bank, UPI and attachment details are
 * left out on purpose: a friend needs the split, not my payment instrument.
 */
const COPY_FIELDS = [
    "id", "type", "amount", "note", "title", "date", "payerId", "friendIds",
    "customSplits", "groupId", "isBill", "label", "category", "subcategory",
    "subtype", "counterparty", "counterpartyType", "currency", "createdAt",
    "settledFriendIds",
];

/** Same shape the app writes (ExpenseService._copyFor + _asMirror). */
function copyFor(data: Raw, target: string, creator: string): Raw {
    const out: Raw = {};
    for (const k of COPY_FIELDS) if (data[k] !== undefined) out[k] = data[k];
    const splits = data.customSplits as Record<string, number> | undefined;
    if (splits && typeof splits === "object" && Object.keys(splits).length > 0) {
        out.amount = Number(splits[target] ?? 0);
        out.friendIds = [creator];
    }
    out.mirroredFrom = creator;
    return out;
}

export interface SaveResult {
    /** Friends whose copy could not be written or removed. */
    failed: string[];
}

export class ExpenseService {
    static async getExpenses(userId: string, limitCount?: number): Promise<ExpenseItem[]> {
        let q = query(collection(db, "users", userId, "expenses"), orderBy("date", "desc"));
        if (limitCount) {
            q = query(q, limit(limitCount));
        }
        const snapshot = await getDocs(q);
        return snapshot.docs.map(doc => expenseConverter.fromFirestore(doc));
    }

    static streamExpenses(userId: string, callback: (items: ExpenseItem[]) => void) {
        const q = query(collection(db, "users", userId, "expenses"), orderBy("date", "desc"));
        return onSnapshot(q, (snapshot) => {
            const items = snapshot.docs.map(doc => expenseConverter.fromFirestore(doc));
            callback(items);
        });
    }

    /**
     * Deletes the expense for everyone on it, like the app: my record, then
     * each friend's copy. It used to delete only mine, so the friend kept a
     * debt that no longer existed.
     */
    static async deleteExpense(userId: string, expenseId: string): Promise<SaveResult> {
        const ref = doc(db, "users", userId, "expenses", expenseId);
        let before: Raw | null = null;
        try {
            const snap = await getDoc(ref);
            before = snap.exists() ? (snap.data() as Raw) : null;
        } catch {
            before = null;
        }
        await deleteDoc(ref);
        if (!before) return { failed: [] };
        return ExpenseService.removeCopies(userId, expenseId, copyTargets(before as unknown as SplitTx, userId));
    }

    /**
     * Saves (merges) an expense and keeps every friend's copy in step: new
     * participants get a copy, removed ones lose theirs. Editing a copy of a
     * FRIEND's split changes only my own labels — the amount, payer and people
     * stay as the friend set them, and nothing is pushed to others.
     */
    static async saveExpense(userId: string, id: string, patch: Raw): Promise<SaveResult> {
        const ref = doc(db, "users", userId, "expenses", id);
        const snap = await getDoc(ref);
        const before = snap.exists() ? (snap.data() as Raw) : null;

        const creator = String(before?.mirroredFrom ?? "").trim();
        if (before && creator && creator !== userId) {
            const own: Raw = { ...patch };
            for (const f of SHARED_FIELDS) delete own[f];
            await setDoc(ref, own, { merge: true });
            return { failed: [] };
        }

        const write: Raw = { ...patch, id };
        const after: Raw = { ...(before ?? {}), ...write };
        const shared = Array.isArray(after.friendIds) && (after.friendIds as unknown[]).length > 0;
        if (shared && !String(after.payerId ?? "").trim()) {
            write.payerId = userId;
            after.payerId = userId;
        }
        await setDoc(ref, write, { merge: true });

        const now = copyTargets(after as unknown as SplitTx, userId);
        const prev = before ? copyTargets(before as unknown as SplitTx, userId) : new Set<string>();
        const failed: string[] = [];
        await Promise.all(
            [...now].map((t) =>
                setDoc(doc(db, "users", t, "expenses", id), copyFor(after, t, userId)).catch((err) => {
                    console.warn(`[ExpenseService] copy to ${t.slice(-4)} failed`, err);
                    failed.push(t);
                }),
            ),
        );
        const gone = [...prev].filter((t) => !now.has(t));
        const removed = await ExpenseService.removeCopies(userId, id, new Set(gone));
        return { failed: [...failed, ...removed.failed] };
    }

    static async removeCopies(userId: string, id: string, targets: Set<string>): Promise<SaveResult> {
        const failed: string[] = [];
        await Promise.all(
            [...targets].map((t) =>
                deleteDoc(doc(db, "users", t, "expenses", id)).catch((err) => {
                    console.warn(`[ExpenseService] removing copy for ${t.slice(-4)} failed`, err);
                    failed.push(t);
                }),
            ),
        );
        return { failed };
    }

    static async addExpense(userId: string, expense: ExpenseItem) {
        let ref;
        if (!expense.id) {
            ref = doc(collection(db, "users", userId, "expenses"));
            expense.id = ref.id;
        } else {
            ref = doc(db, "users", userId, "expenses", expense.id);
        }

        console.log(`[ExpenseService] Save/Update expense ${expense.id} for ${userId}`);
        try {
            await setDoc(ref, expenseConverter.toFirestore(expense));
            console.log(`[ExpenseService] Successfully wrote expense ${expense.id}`);
        } catch (e) {
            console.error(`[ExpenseService] Failed to write expense`, e);
            throw e;
        }
    }

    static async updateExpense(userId: string, expense: ExpenseItem) {
        return this.addExpense(userId, expense);
    }

    static async getExpensesByFriend(userId: string, friendId: string): Promise<ExpenseItem[]> {
        const q = query(
            collection(db, "users", userId, "expenses"),
            where("friendIds", "array-contains", friendId),
            orderBy("date", "desc")
        );
        const snapshot = await getDocs(q);
        return snapshot.docs.map(doc => expenseConverter.fromFirestore(doc));
    }

    static async getExpensesByGroup(userId: string, groupId: string): Promise<ExpenseItem[]> {
        const q = query(
            collection(db, "users", userId, "expenses"),
            where("groupId", "==", groupId),
            orderBy("date", "desc")
        );
        const snapshot = await getDocs(q);
        return snapshot.docs.map(doc => expenseConverter.fromFirestore(doc));
    }
}
