/**
 * ERP ↔ KrishiDukan integration Cloud Functions.
 *
 * These three endpoints let an ERP admin connect their KrishiDukan seller
 * account to their ERP tenant, fetch their online orders, and disconnect when
 * needed. All communication with the KrishiDukan server is backend-to-backend
 * (using a shared service secret) so no KrishiDukan credentials are ever
 * exposed to the browser.
 *
 * Security model (server-enforced; nothing from the client is trusted):
 *   • Caller must present a valid ERP Firebase ID token.
 *   • Caller's tenantId is read from users/{uid} in Firestore — never from
 *     the request body — so a user cannot act for a different tenant.
 *   • Caller must hold role 'admin' or 'shopkeeper' within that tenant.
 *   • The KrishiDukan phone number is provided by the caller but only stored
 *     after the KrishiDukan server confirms the account exists.
 *   • Orders are fetched through the KrishiDukan API; ERP Cloud Functions
 *     never read the KrishiDukan Firestore directly.
 */

import * as admin from 'firebase-admin';
import * as logger from 'firebase-functions/logger';
import { onRequest } from 'firebase-functions/v2/https';
import corsLib from 'cors';
import type { Request, Response } from 'express';

// ─── CORS ─────────────────────────────────────────────────────────────────────
const ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'https://finny-erp-uat.web.app',
  'https://karanarjun-pvt-ltd.web.app',
  'https://karanarjunerp.com',
  'https://www.karanarjunerp.com',
];
const cors = corsLib({ origin: ALLOWED_ORIGINS, methods: ['GET', 'POST', 'OPTIONS'] });

// ─── KrishiDukan config (lazy — not at module load) ───────────────────────────
function getKdSecret(): string {
  const v = process.env.KD_ERP_SERVICE_SECRET;
  if (!v) throw httpError(500, 'KrishiDukan service secret not configured (KD_ERP_SERVICE_SECRET missing)');
  return v;
}
function getKdApiBase(): string {
  return (process.env.KD_API_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function httpError(status: number, msg: string): HttpError {
  return new HttpError(status, msg);
}

/** Verifies the ERP Firebase ID token from Authorization header. */
async function authenticate(req: Request): Promise<admin.auth.DecodedIdToken> {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) throw httpError(401, 'Missing or malformed Authorization header');
  try {
    return await admin.auth().verifyIdToken(header.slice(7));
  } catch {
    throw httpError(401, 'Invalid or expired ID token');
  }
}

interface CallerContext {
  uid: string;
  tenantId: string;
  role: string;
}

/**
 * Reads the caller's tenantId and role from Firestore (never from the request).
 * Throws 403 if the caller is not an admin or shopkeeper.
 */
async function resolveCallerContext(uid: string): Promise<CallerContext> {
  const snap = await admin.firestore().doc(`users/${uid}`).get();
  if (!snap.exists) throw httpError(403, 'User record not found.');
  const d = snap.data()!;
  const tenantId = d.tenantId as string | undefined;
  const role = d.role as string | undefined;
  if (!tenantId) throw httpError(403, 'No tenant associated with this account.');
  if (role !== 'admin' && role !== 'shopkeeper') {
    throw httpError(403, 'Only admins and shopkeepers can manage the KrishiDukan connection.');
  }
  return { uid, tenantId, role };
}

/** Normalizes a phone string to digits only; returns null if fewer than 10 digits. */
function normalizeDigits(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 10 ? digits : null;
}

/** Returns E.164: assumes Indian (+91) if exactly 10 digits. */
function toE164(digits: string): string {
  return digits.length === 10 ? `+91${digits}` : `+${digits}`;
}

/** Wraps a handler in CORS + unified error handling. */
function withCors(handler: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response): void => {
    cors(req, res, async () => {
      try {
        await handler(req, res);
      } catch (err) {
        if (err instanceof HttpError) {
          res.status(err.status).json({ error: err.message });
        } else {
          logger.error('[krishidukan] Unhandled error', err);
          res.status(500).json({ error: 'Internal server error' });
        }
      }
    });
  };
}

/** GETs a KrishiDukan API endpoint with the shared service secret. */
async function kdGet(path: string): Promise<{ ok: boolean; status: number; data: unknown }> {
  const url = `${getKdApiBase()}${path}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${getKdSecret()}` },
  });
  let data: unknown;
  try { data = await res.json(); } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}

// ─── verifyAndLinkKrishiDukanAccount ─────────────────────────────────────────
/**
 * POST /api/krishidukan/link
 * Body: { phone: string }
 *
 * Verifies that a KrishiDukan retailer/manufacturer account exists for the given
 * phone number, then stores the link in tenants/{tenantId}/settings/krishidukan.
 * If a link already exists for the same phone, the call is idempotent (updates
 * cached shop info). If a DIFFERENT phone is already linked, it returns 409 —
 * the caller must unlink first.
 */
export const verifyAndLinkKrishiDukanAccount = onRequest(
  { region: 'asia-south1' },
  withCors(async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

    const decoded = await authenticate(req);
    const caller = await resolveCallerContext(decoded.uid);

    const rawPhone = String((req.body as Record<string, unknown>)?.phone ?? '').trim();
    const digits = normalizeDigits(rawPhone);
    if (!digits) throw httpError(400, 'A valid 10-digit phone number is required.');

    const e164 = toE164(digits);

    // Check for conflicting existing link.
    const settingsRef = admin.firestore().doc(
      `tenants/${caller.tenantId}/settings/krishidukan`,
    );
    const existing = await settingsRef.get();
    if (existing.exists) {
      const linked = existing.data()?.kdLinkedPhone as string | undefined;
      if (linked && linked !== e164) {
        throw httpError(
          409,
          `This tenant already has a different KrishiDukan account linked (${linked}). Unlink it first.`,
        );
      }
    }

    // Ask KrishiDukan whether this account exists.
    const kdRes = await kdGet(
      `/api/erp/shop-info?phone=${encodeURIComponent(e164)}`,
    );
    if (kdRes.status === 404) {
      throw httpError(404, 'No KrishiDukan account found for this phone number.');
    }
    if (!kdRes.ok) {
      logger.error('[krishidukan] shop-info error', { status: kdRes.status, data: kdRes.data });
      throw httpError(502, 'Could not reach KrishiDukan. Please try again.');
    }

    const shopInfo = kdRes.data as {
      shopName?: string;
      status?: string;
      type?: string;
    };

    const now = admin.firestore.FieldValue.serverTimestamp();
    await settingsRef.set(
      {
        kdLinkedPhone: e164,
        kdShopName: shopInfo.shopName ?? null,
        kdShopStatus: shopInfo.status ?? null,
        kdShopType: shopInfo.type ?? 'retailer',
        kdLinkedAt: now,
        kdLinkedBy: caller.uid,
        kdStatusUpdatedAt: now,
      },
      { merge: true },
    );

    logger.info(`[krishidukan] ${caller.tenantId} linked to KD account ${e164}`);
    res.json({
      linked: true,
      phone: e164,
      shopName: shopInfo.shopName ?? null,
      shopStatus: shopInfo.status ?? null,
    });
  }),
);

// ─── getKrishiDukanOrders ─────────────────────────────────────────────────────
/**
 * GET /api/krishidukan/orders?limit=<n>&after=<iso>&status=<status>
 *
 * Fetches the caller's tenant's KrishiDukan online orders. The linked phone is
 * read from settings/krishidukan — the caller cannot supply their own phone.
 * Also refreshes the cached shop status on each call.
 */
export const getKrishiDukanOrders = onRequest(
  { region: 'asia-south1' },
  withCors(async (req, res) => {
    if (req.method !== 'GET') { res.status(405).json({ error: 'Method not allowed' }); return; }

    const decoded = await authenticate(req);
    const caller = await resolveCallerContext(decoded.uid);

    const settingsSnap = await admin.firestore()
      .doc(`tenants/${caller.tenantId}/settings/krishidukan`)
      .get();

    const kdLinkedPhone = settingsSnap.data()?.kdLinkedPhone as string | undefined;
    if (!kdLinkedPhone) {
      throw httpError(400, 'No KrishiDukan account linked. Connect an account first.');
    }

    // Build the KD API URL forwarding pagination params.
    const { limit, after, status } = req.query as Record<string, string | undefined>;
    const qp = new URLSearchParams();
    qp.set('phone', kdLinkedPhone);
    if (limit) qp.set('limit', limit);
    if (after) qp.set('after', after);
    if (status) qp.set('status', status);

    const kdRes = await kdGet(`/api/erp/seller-orders?${qp.toString()}`);
    if (!kdRes.ok) {
      logger.error('[krishidukan] seller-orders error', { status: kdRes.status, data: kdRes.data });
      throw httpError(502, 'Could not fetch orders from KrishiDukan. Please try again.');
    }

    // Opportunistically refresh cached shop status (best-effort — no await on write).
    void kdGet(`/api/erp/shop-info?phone=${encodeURIComponent(kdLinkedPhone)}`).then(infoRes => {
      if (infoRes.ok) {
        const info = infoRes.data as { status?: string };
        if (info.status) {
          admin.firestore()
            .doc(`tenants/${caller.tenantId}/settings/krishidukan`)
            .set(
              { kdShopStatus: info.status, kdStatusUpdatedAt: admin.firestore.FieldValue.serverTimestamp() },
              { merge: true },
            )
            .catch(() => {});
        }
      }
    });

    res.json(kdRes.data);
  }),
);

// ─── unlinkKrishiDukanAccount ─────────────────────────────────────────────────
/**
 * POST /api/krishidukan/unlink
 *
 * Removes the KrishiDukan link and all cached shop info from the tenant's
 * settings. Does not delete any locally-cached order data (there is none —
 * orders are always fetched live from KrishiDukan).
 */
export const unlinkKrishiDukanAccount = onRequest(
  { region: 'asia-south1' },
  withCors(async (req, res) => {
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

    const decoded = await authenticate(req);
    const caller = await resolveCallerContext(decoded.uid);

    const settingsRef = admin.firestore().doc(
      `tenants/${caller.tenantId}/settings/krishidukan`,
    );

    await settingsRef.set(
      {
        kdLinkedPhone: admin.firestore.FieldValue.delete(),
        kdShopName: admin.firestore.FieldValue.delete(),
        kdShopStatus: admin.firestore.FieldValue.delete(),
        kdShopType: admin.firestore.FieldValue.delete(),
        kdLinkedAt: admin.firestore.FieldValue.delete(),
        kdLinkedBy: admin.firestore.FieldValue.delete(),
        kdStatusUpdatedAt: admin.firestore.FieldValue.delete(),
      },
      { merge: true },
    );

    logger.info(`[krishidukan] ${caller.tenantId} unlinked KrishiDukan account`);
    res.json({ unlinked: true });
  }),
);
