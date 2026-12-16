import { useMemo } from 'react';
import { useAnalyticsCollection } from './useAnalyticsCollection';
import { customerBooks, type Customer } from '../utils/customerLedger';

export function useCustomerBooks(tenantId?: string | null) {
    const people = useAnalyticsCollection(tenantId, 'retailers');
    const sales = useAnalyticsCollection(tenantId, 'salesOrders');
    const customers = useMemo(() => people.docs.filter(d => d.data().deleted !== true).map(d => {
        const data = d.data();
        return { ...data, id: d.id, number: String(data.number ?? data.phone ?? '') } as Customer;
    }), [people.docs]);
    const result = useMemo(() => customerBooks(customers, sales.docs.map(d => ({ ...d.data(), id: d.id }))), [customers, sales.docs]);
    return { customers, ...result, loading: people.loading || sales.loading, error: people.error || sales.error };
}
