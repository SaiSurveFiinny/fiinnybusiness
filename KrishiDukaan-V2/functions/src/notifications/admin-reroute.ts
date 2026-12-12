import * as admin from "firebase-admin";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions/v2";
import { firstPhone } from "../notify";

const db = (): admin.firestore.Firestore => admin.firestore();

/**
 * Formats a Firestore Timestamp (or ISO string) as DD/MM/YYYY in IST (Asia/Kolkata).
 * Returns "" when the value is absent or unparseable.
 */
function formatOrderDate(createdAt: unknown): string {
  let ms = 0;
  if (createdAt && typeof (createdAt as { toMillis?: () => number }).toMillis === "function") {
    ms = (createdAt as { toMillis: () => number }).toMillis();
  } else if (typeof createdAt === "string") {
    ms = Date.parse(createdAt);
  }
  if (!ms) return "";
  // Shift UTC millis to IST (UTC+5:30) and extract date components
  const ist = new Date(ms + 5.5 * 3600 * 1000);
  const d = String(ist.getUTCDate()).padStart(2, "0");
  const m = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const y = ist.getUTCFullYear();
  return `${d}/${m}/${y}`;
}

/**
 * Fires when an admin reroutes an order to a different seller (admin "Route Order").
 *
 * Detection: `adminReassignment.at` changes — the transaction in
 * reassignOrderByAdmin() writes a fresh ISO timestamp on every reroute, so
 * before.adminReassignment.at !== after.adminReassignment.at means a new rerouting
 * event just committed.
 *
 * Recipient: the ORIGINAL seller (adminReassignment.fromSellerPhone), NOT the
 * customer and NOT the new seller.
 *
 * Template: order_rerouted_notice (Hindi, Utility).
 *   {{1}} = original seller's business name
 *   {{2}} = product summary (first item + "+N more")
 *   {{3}} = original order date DD/MM/YYYY
 *   {{4}} = admin-supplied rerouting reason
 *
 * Idempotency: waNotifications doc ID = `rerouted_{orderId}_{adminReassignment.at}`.
 * Since `at` changes on each reroute, a second reroute of the same order correctly
 * generates a new notification while concurrent trigger re-deliveries for the same
 * reroute event are deduplicated by Firestore .create() (throws ALREADY_EXISTS).
 */
export const notifySellerOnAdminReroute = onDocumentUpdated(
  { document: "orders/{orderId}", region: "asia-south1" },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();

    const beforeAt = String(before?.adminReassignment?.at ?? "");
    const afterAt = String(after?.adminReassignment?.at ?? "");

    // Skip: no adminReassignment, or same event re-firing (at unchanged)
    if (!afterAt || beforeAt === afterAt) return;

    const reroute = after!.adminReassignment as {
      at: string;
      reason?: string;
      fromSellerPhone?: string;
      fromSellerName?: string;
    };

    const fromPhone = firstPhone(reroute.fromSellerPhone);
    if (!fromPhone) {
      logger.warn("[notifySellerOnAdminReroute] no fromSellerPhone", { orderId: event.params.orderId });
      return;
    }

    const reason = String(reroute.reason ?? "").trim();
    if (!reason) {
      // Per spec: do not substitute a generic message when reason is absent.
      logger.warn("[notifySellerOnAdminReroute] missing rerouting reason — skipping WA", { orderId: event.params.orderId });
      return;
    }

    const sellerName = String(reroute.fromSellerName ?? "").trim() || fromPhone;

    // Build product summary from order items (name preserved across listingId remapping).
    const items = Array.isArray(after!.items) ? after!.items as Array<Record<string, unknown>> : [];
    const firstName = String(items[0]?.name ?? items[0]?.productName ?? "").trim();
    const productSummary = items.length > 1
      ? `${firstName} +${items.length - 1} more`
      : firstName || event.params.orderId;

    const orderDate = formatOrderDate(after!.createdAt);
    const orderId = event.params.orderId;

    // `at` is an ISO string — no `/` characters, so safe as a Firestore doc ID fragment.
    const waDocId = `rerouted_${orderId}_${afterAt}`;
    const waRef = db().collection("waNotifications").doc(waDocId);

    try {
      await waRef.create({
        phone: fromPhone,
        message: `Order rerouted: ${productSummary} — ${reason}`,
        template: "order_rerouted_notice",
        payload: { sellerName, productSummary, orderDate, reason },
        source: { event: "admin_reroute", entityType: "order", entityId: orderId },
        status: "pending",
        type: "order",
        metaMessageId: null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        sentAt: null,
        deliveredAt: null,
        readAt: null,
        failedAt: null,
        retryCount: 0,
        maxRetries: 3,
        lastError: null,
      });
      logger.info("[notifySellerOnAdminReroute] queued", { orderId, waDocId });
    } catch (err) {
      const isAlreadyExists =
        (err as { code?: number | string }).code === 6 ||
        (err as { code?: number | string }).code === "already-exists";
      if (isAlreadyExists) {
        logger.info("[notifySellerOnAdminReroute] duplicate skipped", { waDocId });
        return;
      }
      // Rerouting is committed — WA failure must not propagate or undo the swap.
      logger.error("[notifySellerOnAdminReroute] failed to queue WA notification", {
        orderId,
        waDocId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  },
);
