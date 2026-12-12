/**
 * Weekly cart-reminder campaign — scheduled Cloud Function.
 *
 * Runs every Saturday at 18:00 IST. Finds carts whose `updatedAt` is at least
 * 10 days old (conservative proxy for item age — no per-item timestamps exist in
 * the current StoredCartItem schema). Queues one `cart_reminder` WhatsApp message
 * per eligible customer. The existing `sendWaNotification` Cloud Function picks
 * them up and dispatches them via the Cloud API.
 *
 * DATA GAP: StoredCartItem does not store per-item addedAt timestamps. We use
 * cart-level updatedAt as the eligibility signal. If a cart has not been modified
 * in ≥ 10 days, all its items have been there at least 10 days. Carts modified
 * more recently (e.g. a new item was just added alongside old ones) are excluded
 * in full to avoid sending "10 days" for a newly added product.
 *
 * IDEMPOTENCY: waNotification doc ID = cart_reminder_{weekKey}_{phone10}.
 * Firestore .create() rejects duplicates — a second invocation within the same
 * ISO week (e.g. a scheduler retry or an admin-triggered run) cannot double-send.
 *
 * The admin-triggered campaign uses the same weekKey and idempotency scheme via
 * app/lib/cart-reminder-campaign.ts (Next.js Admin SDK). They share eligibility
 * logic and produce identical doc IDs, so whichever runs first wins.
 */

import * as admin from "firebase-admin";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { FieldValue } from "firebase-admin/firestore";
import { firstPhone } from "../notify";

const db = (): admin.firestore.Firestore => admin.firestore();

const MIN_DAYS = 10;
const DAY_MS = 24 * 3600 * 1000;
const BATCH_SIZE = 200;
const MAX_CARTS = 2000;

/** ISO year-week key in IST — matches the formula in app/lib/cart-reminder-campaign.ts. */
function isoWeekKey(nowMs: number): string {
  const ist = new Date(nowMs + 5.5 * 3600 * 1000);
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}W${String(weekNo).padStart(2, "0")}`;
}

export const weeklyCartReminder = onSchedule(
  {
    schedule: "0 18 * * 6", // Every Saturday at 18:00
    timeZone: "Asia/Kolkata",
    region: "asia-south1",
    timeoutSeconds: 540,
  },
  async () => {
    const nowMs = Date.now();
    const weekKey = isoWeekKey(nowMs);
    const cutoff = admin.firestore.Timestamp.fromMillis(nowMs - MIN_DAYS * DAY_MS);

    const campaignRef = db().collection("cartReminderCampaigns").doc();
    await campaignRef.set({
      type: "scheduled",
      weekKey,
      startedAt: FieldValue.serverTimestamp(),
      startedBy: null,
      status: "running",
      eligibleCount: 0,
      sentCount: 0,
      skippedCount: 0,
      failedCount: 0,
      completedAt: null,
    });

    let eligible = 0, sent = 0, skipped = 0, failed = 0;
    let cursor: admin.firestore.QueryDocumentSnapshot | undefined;
    let scanned = 0;

    try {
      while (scanned < MAX_CARTS) {
        let q: admin.firestore.Query = db()
          .collection("carts")
          .where("updatedAt", "<=", cutoff)
          .orderBy("updatedAt", "asc")
          .limit(BATCH_SIZE);
        if (cursor) q = q.startAfter(cursor);

        const page = await q.get();
        if (page.empty) break;
        cursor = page.docs[page.docs.length - 1];
        scanned += page.size;

        // Collect eligible entries for this page
        const eligible_entries: Array<{
          phone: string;
          phone10: string;
          productId: string;
          daysInCart: number;
        }> = [];

        for (const snap of page.docs) {
          const d = snap.data();
          const updatedAt = d?.updatedAt as admin.firestore.Timestamp | undefined;
          if (!updatedAt || typeof updatedAt.toMillis !== "function") continue;
          const items = Array.isArray(d?.items) ? (d.items as Array<Record<string, unknown>>) : [];
          if (items.length === 0) continue;
          const phone = firstPhone(d?.phone, snap.id);
          if (!phone) continue;
          const productId = String(items[0]?.productId ?? "").trim();
          if (!productId) continue;
          const daysInCart = Math.max(MIN_DAYS, Math.floor((nowMs - updatedAt.toMillis()) / DAY_MS));
          eligible++;
          eligible_entries.push({ phone, phone10: phone.replace(/\D/g, "").slice(-10), productId, daysInCart });
        }

        if (eligible_entries.length === 0) {
          if (page.size < BATCH_SIZE) break;
          continue;
        }

        // Batch-fetch product names
        const uniqueProductIds = Array.from(new Set(eligible_entries.map((e) => e.productId)));
        const productSnaps = await db().getAll(
          ...uniqueProductIds.map((id) => db().collection("products").doc(id)),
        );
        const productNames = new Map<string, string>();
        for (const pSnap of productSnaps) {
          if (pSnap.exists) productNames.set(pSnap.id, String(pSnap.data()?.name ?? "").trim());
        }

        // Batch-fetch customer names (users keyed by 10-digit phone)
        const phones10 = Array.from(new Set(eligible_entries.map((e) => e.phone10)));
        const userSnaps = await db().getAll(
          ...phones10.map((ph) => db().collection("users").doc(ph)),
        );
        const customerNames = new Map<string, string>();
        for (const uSnap of userSnaps) {
          if (uSnap.exists) {
            const u = uSnap.data()!;
            const name = String(u.name ?? u.ownerName ?? u.businessName ?? "").trim();
            if (name) customerNames.set(uSnap.id, name);
          }
        }

        for (const { phone, phone10, productId, daysInCart } of eligible_entries) {
          const productName = productNames.get(productId) ?? "";
          if (!productName) { failed++; continue; }

          const customerName = customerNames.get(phone10) || phone10;
          const waPhone = phone.startsWith("91") ? phone : `91${phone10}`;
          const waDocId = `cart_reminder_${weekKey}_${phone10}`;

          try {
            await db().collection("waNotifications").doc(waDocId).create({
              phone: waPhone,
              message: `${productName} is waiting in your cart`,
              template: "cart_reminder",
              payload: { customerName, productName, daysInCart: String(daysInCart) },
              source: { event: "cart_reminder_campaign", entityType: "campaign", entityId: campaignRef.id },
              status: "pending",
              type: "marketing",
              metaMessageId: null,
              createdAt: FieldValue.serverTimestamp(),
              sentAt: null,
              deliveredAt: null,
              readAt: null,
              failedAt: null,
              retryCount: 0,
              maxRetries: 2,
              lastError: null,
            });
            sent++;
          } catch (err) {
            const isAlreadyExists =
              (err as { code?: number | string }).code === 6 ||
              (err as { code?: number | string }).code === "already-exists";
            if (isAlreadyExists) { skipped++; continue; }
            failed++;
            logger.error("[weeklyCartReminder] queue failed", {
              waDocId,
              err: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (page.size < BATCH_SIZE) break;
      }
    } finally {
      await campaignRef.update({
        status: "completed",
        eligibleCount: eligible,
        sentCount: sent,
        skippedCount: skipped,
        failedCount: failed,
        completedAt: FieldValue.serverTimestamp(),
      }).catch(() => undefined);
    }

    logger.info("[weeklyCartReminder] complete", { weekKey, eligible, sent, skipped, failed });
  },
);
