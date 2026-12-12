/**
 * Cart-reminder campaign logic — shared by the admin API route and callable
 * from the Cloud Function scheduler via its own parallel implementation.
 *
 * DATA GAP NOTE: StoredCartItem has no per-item addedAt timestamp. This module
 * uses cart-level `updatedAt` as a conservative eligibility proxy:
 *   - A cart untouched for ≥ MIN_DAYS means every item in it has been there
 *     for at least MIN_DAYS (since any add/remove resets updatedAt).
 *   - Carts where a new item was recently added are excluded in full — we cannot
 *     tell which items are old, so we do not guess.
 * {{3}} = floor((now − cart.updatedAt) / DAY_MS), i.e. the minimum days any
 * item has been in the cart.
 */

import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";

export const MIN_DAYS_IN_CART = 10;
const DAY_MS = 24 * 3600 * 1000;
const BATCH_SIZE = 200;
const MAX_CARTS = 2000;

export type CampaignStatus = "running" | "completed" | "failed";

export interface CampaignRecord {
  id: string;
  type: "scheduled" | "manual";
  weekKey: string;
  startedAt: unknown;
  startedBy: string | null;
  status: CampaignStatus;
  eligibleCount: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  completedAt: unknown;
}

export interface CampaignResult {
  campaignId: string;
  weekKey: string;
  eligible: number;
  sent: number;
  skipped: number;
  failed: number;
}

/** ISO year-week key in IST, e.g. "2026W50". Accounts for IST timezone boundary. */
export function isoWeekKey(nowMs: number): string {
  // Shift UTC to IST (UTC+5:30) before computing ISO week
  const ist = new Date(nowMs + 5.5 * 3600 * 1000);
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  const dayNum = d.getUTCDay() || 7; // Sunday → 7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum); // move to Thursday of this ISO week
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}W${String(weekNo).padStart(2, "0")}`;
}

/** Returns the number of eligible carts without sending anything. */
export async function previewEligibleCarts(nowMs: number): Promise<number> {
  const db = getAdminDb();
  const cutoff = db.collection("carts").firestore.constructor
    ? undefined
    : undefined; // unused — just for type resolution
  void cutoff;

  // We need Timestamp from the admin SDK. Import here to avoid top-level admin import issues.
  const { Timestamp } = await import("firebase-admin/firestore");
  const cutoffTs = Timestamp.fromMillis(nowMs - MIN_DAYS_IN_CART * DAY_MS);

  let count = 0;
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  let scanned = 0;

  while (scanned < MAX_CARTS) {
    let q = db
      .collection("carts")
      .where("updatedAt", "<=", cutoffTs)
      .orderBy("updatedAt", "asc")
      .limit(BATCH_SIZE) as FirebaseFirestore.Query;
    if (cursor) q = q.startAfter(cursor);

    const page = await q.get();
    if (page.empty) break;
    cursor = page.docs[page.docs.length - 1];
    scanned += page.size;

    for (const snap of page.docs) {
      const d = snap.data();
      const items = Array.isArray(d?.items) ? d.items : [];
      const phone = String(d?.phone ?? snap.id ?? "").trim();
      if (items.length > 0 && phone) count++;
    }
    if (page.size < BATCH_SIZE) break;
  }
  return count;
}

/** Writes idempotent waNotification docs and campaign records. Safe to retry. */
export async function runCampaign(options: {
  initiator: "scheduled" | "manual";
  adminUid?: string;
  dryRun?: boolean;
  nowMs?: number;
}): Promise<CampaignResult> {
  const { initiator, adminUid, dryRun = false, nowMs = Date.now() } = options;
  const db = getAdminDb();
  const { Timestamp } = await import("firebase-admin/firestore");

  const weekKey = isoWeekKey(nowMs);
  const cutoffTs = Timestamp.fromMillis(nowMs - MIN_DAYS_IN_CART * DAY_MS);

  const campaignRef = dryRun ? null : db.collection("cartReminderCampaigns").doc();
  if (campaignRef) {
    await campaignRef.set({
      type: initiator,
      weekKey,
      startedAt: FieldValue.serverTimestamp(),
      startedBy: adminUid ?? null,
      status: "running" as CampaignStatus,
      eligibleCount: 0,
      sentCount: 0,
      skippedCount: 0,
      failedCount: 0,
      completedAt: null,
    });
  }

  const campaignId = campaignRef?.id ?? "dry-run";
  let eligible = 0, sent = 0, skipped = 0, failed = 0;
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  let scanned = 0;

  try {
    while (scanned < MAX_CARTS) {
      let q = db
        .collection("carts")
        .where("updatedAt", "<=", cutoffTs)
        .orderBy("updatedAt", "asc")
        .limit(BATCH_SIZE) as FirebaseFirestore.Query;
      if (cursor) q = q.startAfter(cursor);

      const page = await q.get();
      if (page.empty) break;
      cursor = page.docs[page.docs.length - 1];
      scanned += page.size;

      // Batch-fetch product docs and user docs for this page to minimise round-trips.
      const pageItems: Array<{
        cartDoc: FirebaseFirestore.QueryDocumentSnapshot;
        phone: string;
        productId: string;
        daysInCart: number;
      }> = [];

      for (const snap of page.docs) {
        const d = snap.data();
        const updatedAt = d?.updatedAt as FirebaseFirestore.Timestamp | undefined;
        if (!updatedAt || typeof updatedAt.toMillis !== "function") continue;
        const items = Array.isArray(d?.items) ? (d.items as Array<Record<string, unknown>>) : [];
        if (items.length === 0) continue;
        const phone = String(d?.phone ?? snap.id ?? "").replace(/\D/g, "");
        if (!phone) continue;
        const productId = String(items[0]?.productId ?? "").trim();
        if (!productId) continue;
        const daysInCart = Math.max(MIN_DAYS_IN_CART, Math.floor((nowMs - updatedAt.toMillis()) / DAY_MS));
        eligible++;
        pageItems.push({ cartDoc: snap, phone, productId, daysInCart });
      }

      if (dryRun || pageItems.length === 0) {
        if (page.size < BATCH_SIZE) break;
        continue;
      }

      // Batch-fetch products
      const uniqueProductIds = Array.from(new Set(pageItems.map((i) => i.productId)));
      const productDocs = await db.getAll(
        ...uniqueProductIds.map((id) => db.collection("products").doc(id)),
      );
      const productNames = new Map<string, string>();
      for (const pSnap of productDocs) {
        if (pSnap.exists) productNames.set(pSnap.id, String(pSnap.data()?.name ?? "").trim());
      }

      // Batch-fetch user names (phone format: last-10-digits is the doc ID)
      const phonesToFetch = pageItems.map((i) => i.phone.slice(-10));
      const userDocs = await db.getAll(
        ...phonesToFetch.map((ph) => db.collection("users").doc(ph)),
      );
      const customerNames = new Map<string, string>();
      for (const uSnap of userDocs) {
        if (uSnap.exists) {
          const u = uSnap.data()!;
          const name = String(u.name ?? u.ownerName ?? u.businessName ?? "").trim();
          if (name) customerNames.set(uSnap.id, name);
        }
      }

      for (const { phone, productId, daysInCart } of pageItems) {
        const productName = productNames.get(productId) ?? "";
        if (!productName) { failed++; continue; }

        const phone10 = phone.slice(-10);
        const customerName = customerNames.get(phone10) || phone10;

        // E164 phone for WA delivery
        const waPhone = phone.startsWith("91") ? phone : `91${phone10}`;

        // Stable doc ID: week + phone — deduplicates across scheduled + manual runs
        const waDocId = `cart_reminder_${weekKey}_${phone10}`;

        try {
          await db.collection("waNotifications").doc(waDocId).create({
            phone: waPhone,
            message: `${productName} is waiting in your cart`,
            template: "cart_reminder",
            payload: { customerName, productName, daysInCart: String(daysInCart) },
            source: { event: "cart_reminder_campaign", entityType: "campaign", entityId: campaignId },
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
          console.error("[cart-reminder] queue failed", { waDocId, err: err instanceof Error ? err.message : String(err) });
        }
      }

      if (page.size < BATCH_SIZE) break;
    }
  } finally {
    if (campaignRef) {
      await campaignRef.update({
        status: "completed" as CampaignStatus,
        eligibleCount: eligible,
        sentCount: sent,
        skippedCount: skipped,
        failedCount: failed,
        completedAt: FieldValue.serverTimestamp(),
      }).catch(() => undefined);
    }
  }

  return { campaignId, weekKey, eligible, sent, skipped, failed };
}
