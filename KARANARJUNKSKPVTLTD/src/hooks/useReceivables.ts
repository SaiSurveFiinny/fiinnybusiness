import { useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { receivables } from '../utils/receivables';
import type { useAnalyticsCollection } from './useAnalyticsCollection';
import { usePartnerPayments } from './usePartnerPayments';

type Records = ReturnType<typeof useAnalyticsCollection>;

export function useReceivables(tenantId: string | null | undefined, people: Records, sales: Records) {
    const { userRole } = useAuth();
    const canReadPayments = userRole === 'admin' || userRole === 'analyst';
    const partners = useMemo(() => people.docs.filter(d =>
        !d.data().deleted && d.data().channel !== 'pos').map(d => d.id), [people.docs]);
    const { payments, paymentError, paymentsLoading } = usePartnerPayments(
        canReadPayments ? tenantId : null, partners);
    const balances = useMemo(() => receivables(sales.docs.map(d => d.data()), payments), [sales.docs, payments]);
    return { balances, loading: people.loading || sales.loading || paymentsLoading,
        error: people.error || sales.error || paymentError || (tenantId && !canReadPayments) };
}
