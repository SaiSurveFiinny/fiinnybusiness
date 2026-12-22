import { useEffect, useState } from 'react';
import type { Unsubscribe } from 'firebase/firestore';

/**
 * Live Firestore rows from a subscribe function. `subscribe` returns the
 * listener's Unsubscribe, or null while its inputs (tenant, uid) are not ready.
 * Re-subscribes whenever `deps` change.
 */
export function useLiveQuery<T>(
    subscribe: (onData: (rows: T[]) => void, onError: (e: Error) => void) => Unsubscribe | null,
    deps: unknown[],
): { rows: T[]; loading: boolean; error: Error | null } {
    const [rows, setRows] = useState<T[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        setLoading(true);
        setError(null);
        const unsub = subscribe(
            r => { setRows(r); setLoading(false); },
            e => { setError(e); setLoading(false); },
        );
        if (!unsub) { setRows([]); setLoading(false); }
        return () => { unsub?.(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);

    return { rows, loading, error };
}
