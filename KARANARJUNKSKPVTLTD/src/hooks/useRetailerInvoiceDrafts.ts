import { useEffect, useState } from 'react';
import { onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { getTenantCollection } from '../utils/tenantPath';
import { INVOICE_DRAFTS_SUBCOLLECTION, draftTimestamp, type InvoiceDraft } from '../utils/b2bInvoiceDraft';

export type DraftsState = 'loading' | 'ready' | 'error';

const NONE: InvoiceDraft[] = [];

/**
 * Live list of one retailer's B2B invoice drafts (retailers/{id}/invoiceDrafts),
 * newest first. Runs no listener while `enabled` is false: pass false for any
 * role the rules do not let read retailer subcollections.
 */
export function useRetailerInvoiceDrafts(tenantId: string | null | undefined, retailerId: string | undefined, enabled: boolean) {
    const key = enabled && tenantId && retailerId ? `${tenantId}/${retailerId}` : '';
    // Results are tagged with the listener they came from, so a previous
    // retailer's drafts are never shown while the next one loads.
    const [snapshot, setSnapshot] = useState<{ key: string; drafts: InvoiceDraft[]; state: DraftsState } | null>(null);

    useEffect(() => {
        if (!key || !tenantId || !retailerId) return;
        return onSnapshot(
            getTenantCollection(db, tenantId, 'retailers', retailerId, INVOICE_DRAFTS_SUBCOLLECTION),
            snap => {
                const list = snap.docs.map(d => ({ id: d.id, ...d.data() } as InvoiceDraft));
                // Sorted here, not with orderBy, so a draft whose server timestamp
                // is still pending (or missing) is never dropped from the list.
                const at = (d: InvoiceDraft) => draftTimestamp(d.updatedAt)?.getTime() ?? Number.MAX_SAFE_INTEGER;
                list.sort((a, b) => at(b) - at(a));
                setSnapshot({ key, drafts: list, state: 'ready' });
            },
            err => {
                console.error('Invoice drafts listener failed:', err);
                setSnapshot({ key, drafts: NONE, state: 'error' });
            },
        );
    }, [key, tenantId, retailerId]);

    if (!key) return { drafts: NONE, state: 'ready' as DraftsState };
    if (snapshot?.key !== key) return { drafts: NONE, state: 'loading' as DraftsState };
    return { drafts: snapshot.drafts, state: snapshot.state };
}
