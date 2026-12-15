import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../../../lib/admin-auth";
import { getAdminDb } from "../../../lib/firebase-admin";
import { isoWeekKey, previewEligibleCarts, runCampaign } from "../../../lib/cart-reminder-campaign";

/**
 * GET /api/admin/cart-reminder
 *
 * Returns the count of currently eligible carts and recent campaign history.
 * Safe to call repeatedly — no sends, no state changes.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const caller = await requireAdmin(req);
  if (caller instanceof NextResponse) return caller;

  const nowMs = Date.now();
  const weekKey = isoWeekKey(nowMs);

  const [eligibleCount, campaignsSnap] = await Promise.all([
    previewEligibleCarts(nowMs),
    getAdminDb()
      .collection("cartReminderCampaigns")
      .orderBy("startedAt", "desc")
      .limit(10)
      .get(),
  ]);

  const campaigns = campaignsSnap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as Record<string, unknown>),
    // Convert Timestamps to ISO strings for JSON serialisation
    startedAt: d.data().startedAt?.toDate?.()?.toISOString() ?? null,
    completedAt: d.data().completedAt?.toDate?.()?.toISOString() ?? null,
  }));

  return NextResponse.json({ weekKey, eligibleCount, campaigns });
}

/**
 * POST /api/admin/cart-reminder
 *
 * Body: { action: "preview" | "run" }
 *
 * "preview" — returns the eligible count without sending anything.
 * "run"     — executes the campaign. Respects the weekly idempotency key so
 *             a manual run after the Saturday scheduler cannot double-send.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const caller = await requireAdmin(req);
  if (caller instanceof NextResponse) return caller;

  let body: { action?: string };
  try {
    body = (await req.json()) as { action?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const action = String(body.action ?? "").trim();

  if (action === "preview") {
    const count = await previewEligibleCarts(Date.now());
    return NextResponse.json({ eligibleCount: count });
  }

  if (action === "run") {
    const result = await runCampaign({
      initiator: "manual",
      adminUid: caller.uid,
    });
    return NextResponse.json({ ok: true, ...result });
  }

  return NextResponse.json(
    { error: `Unknown action "${action}". Use "preview" or "run".` },
    { status: 400 },
  );
}
