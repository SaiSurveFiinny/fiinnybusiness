import { useReceivables } from './useReceivables';
import { useMemo } from 'react';
import { useAnalyticsCollection } from './useAnalyticsCollection';

export function useBusinessPosition(tenantId: string | null | undefined) {
    const suppliers = useAnalyticsCollection(tenantId, 'suppliers');
    const people = useAnalyticsCollection(tenantId, 'retailers');
    const sales = useAnalyticsCollection(tenantId, 'salesOrders');
    const retailers = useReceivables(tenantId, people, sales);
    const products = useAnalyticsCollection(tenantId, 'products');
    const figures = useMemo(() => {
        const supplierOutstanding = suppliers.docs.reduce((sum, doc) => sum + (Number(doc.data().outstandingBalance) || 0), 0);
        const { retailerOutstanding } = retailers.balances;
        const inventoryValue = products.docs.reduce((sum, doc) => {
            const d = doc.data();
            return sum + (Number(d.loosePieces) || 0) * (Number(d.sellingPrice) || 0);
        }, 0);
        return {
            ...retailers.balances, supplierOutstanding, inventoryValue,
            netPosition: retailerOutstanding + inventoryValue - supplierOutstanding,
        };
    }, [suppliers.docs, retailers.balances, products.docs]);

    return {
        suppliers, sales,
        figures,
        loading: suppliers.loading || retailers.loading || products.loading,
        error: suppliers.error || retailers.error || products.error,
    };
}
