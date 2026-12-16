import { useEffect, useMemo, useState } from 'react';
import { onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { getTenantCollection } from '../utils/tenantPath';

type PaymentState = { key: string; totals: Map<string, number>; error?: Error };

// Use the same payment subcollections as the partner profile. A payment may
// cover several bills or sit on account without an invoice allocation.
export function usePartnerPayments(tenantId: string | null | undefined, partnerIds: string[]) {
    const key = JSON.stringify([tenantId, [...partnerIds].sort()]);
    const [state, setState] = useState<PaymentState>();
    useEffect(() => {
        if (!tenantId) return;
        const [, ids]: [string, string[]] = JSON.parse(key);
        const totals = new Map<string, number>();
        let active = true;
        const stop = ids.map(id => onSnapshot(getTenantCollection(db, tenantId, 'retailers', id, 'payments'), snap => {
            if (!active) return;
            totals.set(id, snap.docs.reduce((sum, doc) => sum + (Number(doc.data().amount) || 0), 0));
            if (totals.size === ids.length) setState({ key, totals: new Map(totals) });
        }, error => {
            if (active) setState({ key, totals: new Map(), error });
        }));
        return () => {
            active = false;
            stop.forEach(unsubscribe => unsubscribe());
        };
    }, [tenantId, key]);
    const current = state?.key === key ? state : undefined;
    const empty = useMemo(() => new Map<string, number>(), []);
    return { payments: current?.totals ?? empty, paymentError: current?.error,
        paymentsLoading: Boolean(tenantId && partnerIds.length && !current) };
}
