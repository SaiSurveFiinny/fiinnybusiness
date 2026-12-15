import { useEffect, useState } from 'react';
import { onSnapshot, type DocumentData, type FirestoreError, type QueryDocumentSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { getTenantCollection } from '../utils/tenantPath';

interface CollectionResult {
    tenantId: string;
    docs: QueryDocumentSnapshot<DocumentData>[];
    error?: FirestoreError;
}

const noDocs: CollectionResult['docs'] = [];

export function useAnalyticsCollection(tenantId: string | null | undefined, collectionName: string) {
    const [result, setResult] = useState<CollectionResult>();
    useEffect(() => {
        if (!tenantId) return;
        // An ordered field would exclude older documents missing that field.
        return onSnapshot(getTenantCollection(db, tenantId, collectionName),
            snapshot => setResult({ tenantId, docs: snapshot.docs }),
            error => setResult({ tenantId, docs: noDocs, error }));
    }, [tenantId, collectionName]);

    const current = tenantId && result?.tenantId === tenantId ? result : undefined;
    return { docs: current?.docs ?? noDocs, loading: Boolean(tenantId && !current), error: current?.error };
}
