import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { initializeApp, getApps } from "firebase-admin/app";
import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import * as logger from "firebase-functions/logger";

if (getApps().length === 0) initializeApp();
const db = getFirestore();
const fcm = getMessaging();

/**
 * 1. FRIEND MIRROR NOTIFICATION
 * Triggers when a 'shared' expense is mirrored to a friend's feed (creating a debt).
 * Listens to: users/{friendId}/expenses/{expenseId}
 * Metadata to look for: 'mirroredFrom' to distinguish from user's own expenses.
 */
export const onFriendExpenseMirrored = onDocumentCreated(
    {
        document: "users/{friendPhone}/expenses/{expenseId}",
        region: "asia-south1",
        retry: false,
    },
    async (event) => {
        const friendPhone = event.params.friendPhone;
        const snap = event.data;
        if (!snap) return;

        const data = snap.data();

        // Only trigger if this expense was Mirrored (created by someone else)
        const creator = String(data.mirroredFrom || "").trim();
        if (!creator || creator === friendPhone) return;
        // Restored historical copies are not news; don't ping for them.
        if (data.copyRepair) return;

        // The name THIS user saved for the creator, else the creator's profile name.
        // (It used to read a `createdBy` field nobody writes: "New Expense from undefined".)
        const [contactDoc, creatorDoc, friendDoc] = await Promise.all([
            db.collection("users").doc(friendPhone).collection("friends").doc(creator).get(),
            db.collection("users").doc(creator).get(),
            db.collection("users").doc(friendPhone).get(),
        ]);
        const creatorName =
            String(contactDoc.data()?.name || creatorDoc.data()?.name || "").trim() || "A friend";
        const token = friendDoc.data()?.fcmToken;
        if (!token) return;

        const amount = Number(data.amount) || 0;
        const note = String(data.note || data.label || "an expense").trim();
        const payer = String(data.payerId || "").trim();
        const type = String(data.type || "").toLowerCase();
        const label = String(data.label || "").toLowerCase();
        const friendIds: string[] = Array.isArray(data.friendIds) ? data.friendIds : [];
        const isSettlement = type.includes("settle") || label.includes("settle") ||
            (data.isBill === true && friendIds.length === 1);
        const rupees = (v: number) => `₹${Number.isInteger(v) ? v : v.toFixed(2)}`;

        // This user's share, same rule as the app (ledger_math.myShareOf).
        const splits = data.customSplits as Record<string, number> | undefined;
        let share: number;
        if (splits && Object.keys(splits).length > 0) {
            share = Number(splits[friendPhone] || 0);
        } else {
            const people = new Set<string>([payer, ...friendIds].filter(Boolean));
            if (payer && payer !== friendPhone && people.size === 1) people.add(friendPhone);
            share = people.has(friendPhone) && people.size > 0 ? amount / people.size : 0;
        }

        let title: string;
        let body: string;
        if (isSettlement) {
            title = `💸 ${creatorName} recorded a payment`;
            body = payer === friendPhone
                ? `You paid ${creatorName} ${rupees(amount)}.`
                : `${creatorName} paid you ${rupees(amount)}.`;
        } else if (payer === friendPhone) {
            const theirs = Math.max(0, amount - share);
            title = `🧾 ${creatorName} added "${note}"`;
            body = `You paid ${rupees(amount)} · ${creatorName} owes you ${rupees(Math.round(theirs * 100) / 100)}.`;
        } else {
            title = `🧾 ${creatorName} added "${note}"`;
            body = `Your share: ${rupees(Math.round(share * 100) / 100)}.`;
        }

        try {
            await fcm.send({
                token: token,
                notification: { title, body },
                android: {
                    notification: {
                        channelId: "fiinny_social",
                        tag: `friend_expense_${event.params.expenseId}`,
                        clickAction: "FLUTTER_NOTIFICATION_CLICK"
                    }
                },
                data: {
                    type: "friend_expense",
                    expenseId: event.params.expenseId,
                    deeplink: "app://friends", // Open Friend tab to settle
                }
            });
            logger.info(`Sent friend mirror notif (…${friendPhone.slice(-4)})`);
        } catch (e) {
            logger.error("Failed to send friend mirror notif", e);
        }
    }
);

/**
 * 2. MONTHLY SETTLEMENT NUDGE
 * Runs on 1st of every month at 10 AM.
 * Checks if user owes money > ₹500 across all friends.
 */
export const scheduledSettlementNudge = onSchedule(
    {
        schedule: "0 10 1 * *", // 1st of month 10 AM
        timeZone: "Asia/Kolkata",
        retryCount: 3,
    },
    async (event) => {
        logger.info("Starting monthly settlement check");
        const snapshot = await db.collection("users").get();

        const promises = snapshot.docs.map(async (doc) => {
            const userPhone = doc.id;
            const data = doc.data();
            const token = data.fcmToken;
            if (!token) return;

            // Calculate Net Balance (Naive Check from 'friends' subcollection)
            // Real implementation might need aggregating expenses, but let's check 'friends' metadata if available
            // OR checks for 'debts' summary if we maintain it. 
            // For MVP: Let's assume we check 'recent' shared expenses or just send a generic "Check your balances" nudge.

            // Allow checking a 'friends' collection summary if it exists
            const friendsSnap = await db.collection(`users/${userPhone}/friends`).get();
            let totalOwed = 0;

            friendsSnap.docs.forEach(fDoc => {
                const fData = fDoc.data();
                // If 'netBalance' < 0 means I owe money (assuming negative is debt)
                if ((fData.netBalance || 0) < -500) {
                    totalOwed += Math.abs(fData.netBalance);
                }
            });

            if (totalOwed > 500) {
                try {
                    await fcm.send({
                        token: token,
                        notification: {
                            title: "Time to Settle Up? 💸",
                            body: `It's the 1st of the month! You have pending settlements. Clear them to start fresh.`,
                        },
                        data: {
                            type: "settle_nudge",
                            deeplink: "app://friends"
                        }
                    });
                } catch (e) {
                    logger.error(`Failed settlement nudge for ${userPhone}`, e);
                }
            }
        });

        await Promise.all(promises);
    }
);
