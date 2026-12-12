"use client";

import { useCallback, useEffect, useState } from "react";
import { auth } from "../../../firebase";
import { WaSubNav } from "../_components/wa-sub-nav";
import {
  ShoppingCart, Users, Send, RefreshCw, CheckCircle, XCircle,
  Clock, AlertTriangle, CalendarDays, Info,
} from "lucide-react";
import { cn } from "../../../dashboard/_lib/cn";

interface CampaignRecord {
  id: string;
  type: "scheduled" | "manual";
  weekKey: string;
  startedAt: string | null;
  startedBy: string | null;
  status: "running" | "completed" | "failed";
  eligibleCount: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  completedAt: string | null;
}

interface PreviewData {
  weekKey: string;
  eligibleCount: number;
  campaigns: CampaignRecord[];
}

export default function CartReminderPage() {
  const [data, setData] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<CampaignRecord | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch("/api/admin/cart-reminder", {
        headers: { Authorization: `Bearer ${token ?? ""}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load");
      setData(json as PreviewData);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load campaign data");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const handleRun = async () => {
    if (!confirmed) return;
    setRunning(true);
    setRunResult(null);
    setError(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      const res = await fetch("/api/admin/cart-reminder", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({ action: "run" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Campaign failed");
      setRunResult(json as CampaignRecord);
      setConfirmed(false);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Campaign failed");
    } finally {
      setRunning(false);
    }
  };

  // Next Saturday 18:00 IST
  const nextSaturday = (() => {
    const now = new Date();
    const day = now.getDay();
    const daysUntilSat = (6 - day + 7) % 7 || 7;
    const sat = new Date(now);
    sat.setDate(now.getDate() + daysUntilSat);
    sat.setHours(18, 0, 0, 0);
    return sat.toLocaleDateString("en-IN", {
      weekday: "long", day: "2-digit", month: "long", year: "numeric",
      hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata",
    });
  })();

  const thisWeekSent = data?.campaigns.find(
    (c) => c.weekKey === data.weekKey && c.status === "completed",
  );

  return (
    <div className="max-w-3xl mx-auto p-4 sm:p-6 space-y-6">
      <WaSubNav />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <ShoppingCart className="w-5 h-5 text-primary" />
          <h1 className="text-lg font-black text-on-surface">Cart Reminder Campaign</h1>
        </div>
        <p className="text-sm text-on-surface-variant">
          Sends a Hindi WhatsApp message (<code className="text-xs bg-surface-container px-1 rounded">cart_reminder</code>) to customers whose cart has been idle for 10+ days. Scheduled automatically every Saturday at 6:00 PM IST.
        </p>
      </div>

      {/* Template info */}
      <div className="rounded-xl border border-surface-container bg-surface-container-low p-4 space-y-1 text-sm">
        <p className="font-semibold text-on-surface">Template: <code className="font-mono text-xs">cart_reminder</code></p>
        <p className="text-on-surface-variant">Language: Hindi · Category: Marketing · Status: APPROVED</p>
        <p className="text-on-surface-variant italic text-xs mt-1">
          &ldquo;नमस्कार [name] जी 🌾 · [product] पिछले [days] दिनों से आपके कार्ट में रखा है। अब इसे खरीदने का सही समय है।&rdquo;
        </p>
        <p className="text-xs text-on-surface-variant">
          Button: <span className="font-medium">ऑर्डर पूरा करें</span> → krishidukan.com/cart
        </p>
      </div>

      {/* Eligibility note */}
      <div className="flex gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800">
        <Info className="w-4 h-4 shrink-0 mt-0.5" />
        <span>
          <strong>Eligibility:</strong> Carts not modified in the last 10+ days with at least one item. Each customer receives at most one message per campaign week — a manual run after the Saturday scheduler will skip customers already messaged this week.
        </span>
      </div>

      {/* Scheduled info */}
      <div className="flex items-start gap-3 rounded-xl border border-surface-container p-4 bg-white">
        <CalendarDays className="w-5 h-5 text-on-surface-variant shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="text-sm font-semibold text-on-surface">Next scheduled run</p>
          <p className="text-xs text-on-surface-variant">{nextSaturday} IST</p>
          {thisWeekSent && (
            <p className="text-xs text-green-700 font-medium mt-1">
              ✓ Already sent this week ({thisWeekSent.type}) — {thisWeekSent.sentCount} messages, {thisWeekSent.skippedCount} skipped
            </p>
          )}
        </div>
      </div>

      {/* Eligible count */}
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-on-surface-variant">
          <RefreshCw className="w-4 h-4 animate-spin" /> Loading eligible count…
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      ) : (
        <div className="rounded-xl border border-surface-container p-4 bg-white flex items-center gap-4">
          <Users className="w-6 h-6 text-primary shrink-0" />
          <div>
            <p className="text-2xl font-black text-on-surface">{data?.eligibleCount ?? 0}</p>
            <p className="text-xs text-on-surface-variant">customers eligible right now (cart idle 10+ days)</p>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="ml-auto text-on-surface-variant hover:text-on-surface"
            title="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Manual trigger */}
      <div className="rounded-xl border border-surface-container bg-white p-4 space-y-4">
        <p className="text-sm font-semibold text-on-surface">Manual trigger</p>
        <p className="text-xs text-on-surface-variant">
          Sends to all currently eligible customers who have not already received a message this week. This cannot be undone.
        </p>

        <label className="flex items-start gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span className="text-xs text-on-surface">
            I confirm I want to send the <strong>cart_reminder</strong> template to{" "}
            <strong>{data?.eligibleCount ?? "…"} eligible customers</strong>. I understand this cannot be undone.
          </span>
        </label>

        <button
          type="button"
          onClick={handleRun}
          disabled={!confirmed || running || loading}
          className={cn(
            "inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-black uppercase tracking-wider text-white transition-colors disabled:opacity-50",
            "bg-primary hover:bg-primary/90",
          )}
        >
          {running ? (
            <><RefreshCw className="w-4 h-4 animate-spin" /> Sending…</>
          ) : (
            <><Send className="w-4 h-4" /> Send Campaign</>
          )}
        </button>
      </div>

      {/* Run result */}
      {runResult && (
        <div className="rounded-xl border border-green-200 bg-green-50 p-4 space-y-1 text-sm">
          <p className="font-semibold text-green-800 flex items-center gap-1.5">
            <CheckCircle className="w-4 h-4" /> Campaign completed
          </p>
          <p className="text-green-700">Week: <strong>{runResult.weekKey}</strong></p>
          <div className="flex flex-wrap gap-4 text-xs text-green-700 mt-1">
            <span>Eligible: <strong>{runResult.eligibleCount ?? (runResult as unknown as { eligible?: number }).eligible}</strong></span>
            <span>Sent: <strong>{runResult.sentCount ?? (runResult as unknown as { sent?: number }).sent}</strong></span>
            <span>Skipped (already sent): <strong>{runResult.skippedCount ?? (runResult as unknown as { skipped?: number }).skipped}</strong></span>
            <span>Failed: <strong>{runResult.failedCount ?? (runResult as unknown as { failed?: number }).failed}</strong></span>
          </div>
        </div>
      )}

      {/* Campaign history */}
      {data && data.campaigns.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-on-surface">Recent campaigns</p>
          <div className="divide-y divide-surface-container rounded-xl border border-surface-container bg-white overflow-hidden">
            {data.campaigns.map((c) => (
              <div key={c.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                <div className="shrink-0">
                  {c.status === "completed" ? (
                    <CheckCircle className="w-4 h-4 text-green-600" />
                  ) : c.status === "failed" ? (
                    <XCircle className="w-4 h-4 text-red-500" />
                  ) : (
                    <Clock className="w-4 h-4 text-amber-500 animate-pulse" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-on-surface truncate">
                    Week {c.weekKey} · {c.type}
                  </p>
                  <p className="text-xs text-on-surface-variant">
                    {c.startedAt ? new Date(c.startedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—"}
                  </p>
                </div>
                <div className="shrink-0 text-right text-xs text-on-surface-variant space-y-0.5">
                  <p>Sent <span className="font-semibold text-on-surface">{c.sentCount}</span></p>
                  {c.skippedCount > 0 && <p>Skipped {c.skippedCount}</p>}
                  {c.failedCount > 0 && <p className="text-red-600">Failed {c.failedCount}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data && data.campaigns.length === 0 && !loading && (
        <div className="flex items-center gap-2 rounded-xl border border-surface-container bg-surface-container-low px-4 py-3 text-sm text-on-surface-variant">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          No campaigns have run yet.
        </div>
      )}
    </div>
  );
}
