import {
  collection,
  doc,
  arrayUnion,
  getDocs,
  onSnapshot,
  query,
  where,
  GeoPoint,
  serverTimestamp,
  writeBatch,
  runTransaction,
} from 'firebase/firestore';
import { db } from '../../firebase';
import { DEALER_STATUSES, normalizeDealerStatus } from './dealer-status';

/**
 * Shared dealer record. Older records may omit type, interest or status.
 */
export type Dealer = {
  id: string;
  shopName: string;
  ownerName: string;
  phone: string;
  address: string;
  type: string;
  geo: { latitude: number; longitude: number } | null;
  active: boolean;
  createdBy: string;
  createdAt: unknown;
  updatedAt: unknown;
  imageUrl?: string;
  imagePath?: string;

  /**
   * How interested the dealer seemed, as the rep's own assessment — written
   * only by the Flutter Sales App (DealerInterest enum: 'low' | 'considering'
   * | 'veryInterested'). Optional with no fallback: unlike `type`, a missing
   * value means "not assessed", not a default to assume.
   */
  interest?: string;
  status?: string;
};

export type DealerInput = {
  shopName: string;
  ownerName: string;
  phone: string;
  address: string;
  geo: { lat: number; lng: number } | null;
  /** DealerType enum name: 'retailer' | 'distributor' | 'manufacturer' */
  type?: string;
  /** DealerInterest enum name: 'low' | 'considering' | 'veryInterested' ('' = not assessed) */
  interest?: string;
  /** Set when the dealer is created; later changes go through visits (with history). */
  status?: string;
};

function mapDealerDoc(d: { id: string; data: () => Record<string, unknown> }): Dealer {
  const data = d.data();
  const rawGeo = data.geo as any;
  return {
    id: d.id,
    shopName: String(data.shopName ?? ''),
    ownerName: String(data.ownerName ?? ''),
    phone: String(data.phone ?? ''),
    address: String(data.address ?? ''),
    type: String(data.type ?? 'retailer'),
    geo: rawGeo ? { latitude: rawGeo.latitude, longitude: rawGeo.longitude } : null,
    active: data.active !== false,
    createdBy: String(data.createdBy ?? ''),
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    imageUrl: data.imageUrl ? String(data.imageUrl) : undefined,
    imagePath: data.imagePath ? String(data.imagePath) : undefined,
    interest: data.interest ? String(data.interest) : undefined,
    status: normalizeDealerStatus(data.status) || undefined,
  };
}

export async function fetchDealers(uid: string): Promise<Dealer[]> {
  const q = query(
    collection(db, 'dealers'),
    where('createdBy', '==', uid),
    where('active', '==', true),
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => mapDealerDoc(d as any));
}

/** Active dealers created by one sales executive — used by the admin Sales Team detail page. */
export function watchDealersByExec(
  uid: string,
  onChange: (dealers: Dealer[]) => void,
  onError: (error: Error) => void,
): () => void {
  const q = query(
    collection(db, 'dealers'),
    where('createdBy', '==', uid),
    where('active', '==', true),
  );
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map(mapDealerDoc).sort((a, b) => a.shopName.localeCompare(b.shopName)));
  }, onError);
}

/** A single dealer by id, or null if it doesn't exist — used by the admin Dealer Detail page. */
export function watchDealer(
  dealerId: string,
  onChange: (dealer: Dealer | null) => void,
  onError: (error: Error) => void,
): () => void {
  return onSnapshot(doc(db, 'dealers', dealerId), (snap) => {
    onChange(snap.exists() ? mapDealerDoc(snap) : null);
  }, onError);
}

export async function createDealer(uid: string, input: DealerInput): Promise<string> {
  const status = normalizeDealerStatus(input.status || 'Pitching');
  if (!status || status.length > 50) throw new Error('Enter a dealer status of up to 50 characters.');
  const now = serverTimestamp();
  const ref = doc(collection(db, 'dealers'));
  const batch = writeBatch(db);
  batch.set(ref, {
    shopName: input.shopName.trim(),
    ownerName: input.ownerName.trim(),
    phone: input.phone.trim(),
    address: input.address.trim(),
    geo: input.geo ? new GeoPoint(input.geo.lat, input.geo.lng) : null,
    active: true,
    status,
    ...(input.type ? { type: input.type } : {}),
    ...(input.interest ? { interest: input.interest } : {}),
    createdBy: uid,
    createdAt: now,
    updatedAt: now,
  });
  batch.set(doc(collection(db, 'dealerStatusHistory')), {
    dealerId: ref.id, salesExecutiveId: uid, fromStatus: null, toStatus: status,
    source: 'CREATED', changedBy: uid, changedAt: now,
  });
  if (!(DEALER_STATUSES as readonly string[]).includes(status)) {
    batch.set(doc(db, 'dealerStatusOptions', uid), {
      statuses: arrayUnion(status), updatedAt: now,
    }, { merge: true });
  }
  await batch.commit();
  return ref.id;
}

export async function updateDealer(uid: string, original: Dealer, input: DealerInput): Promise<void> {
  const ref = doc(db, 'dealers', original.id);
  await runTransaction(db, async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (!current || current.active === false || current.createdBy !== uid) {
      throw new Error('This dealer is no longer available.');
    }
    const version = original.updatedAt as { isEqual?: (value: unknown) => boolean } | undefined;
    const unchanged = version?.isEqual
      ? version.isEqual(current.updatedAt)
      : version === current.updatedAt;
    if (!unchanged) throw new Error('This dealer changed while you were editing. Reopen it for the latest details.');
    transaction.update(ref, {
      shopName: input.shopName.trim(),
      ownerName: input.ownerName.trim(),
      phone: input.phone.trim(),
      address: input.address.trim(),
      geo: input.geo ? new GeoPoint(input.geo.lat, input.geo.lng) : null,
      ...(input.type !== undefined ? { type: input.type || null } : {}),
      ...(input.interest !== undefined ? { interest: input.interest || null } : {}),
      updatedAt: serverTimestamp(),
    });
  });
}

export async function deactivateDealer(uid: string, dealerId: string): Promise<void> {
  const ref = doc(db, 'dealers', dealerId);
  await runTransaction(db, async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (!current || current.active === false || current.createdBy !== uid) {
      throw new Error('This dealer is no longer available.');
    }
    transaction.update(ref, { active: false, updatedAt: serverTimestamp() });
  });
}
