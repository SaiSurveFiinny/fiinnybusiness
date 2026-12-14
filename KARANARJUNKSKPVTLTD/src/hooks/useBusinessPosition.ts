import { useCustomerBooks } from './useCustomerBooks';
import { useMemo } from 'react';
import { useAnalyticsCollection } from './useAnalyticsCollection';

export function useBusinessPosition(tenantId: string | null | undefined) {
    const suppliers = useAnalyticsCollection(tenantId, 'suppliers');
    const retailers = useCustomerBooks(tenantId);
    const products = useAnalyticsCollection(tenantId, 'products');
    const figures = useMemo(() => {
        const supplierOutstanding = suppliers.docs.reduce((sum, doc) => sum + (Number(doc.data().outstandingBalance) || 0), 0);
        const retailerOutstanding = retailers.customers.reduce((sum, d) => {
            if (d.channel === 'pos') return sum + (retailers.books.get(d.id)?.outstanding ?? 0);
            return sum + Math.max(0, (Number(d.totalSales) || 0) - (Number(d.totalPaid) || 0));
        }, retailers.unassignedDue);
        const inventoryValue = products.docs.reduce((sum, doc) => {
            const d = doc.data();
            return sum + (Number(d.loosePieces) || 0) * (Number(d.sellingPrice) || 0);
        }, 0);
        return {
            unassignedDue: retailers.unassignedDue, supplierOutstanding, retailerOutstanding, inventoryValue,
            netPosition: retailerOutstanding + inventoryValue - supplierOutstanding,
        };
    }, [suppliers.docs, retailers.customers, retailers.books, retailers.unassignedDue, products.docs]);

    return {
        suppliers,
        figures,
        loading: suppliers.loading || retailers.loading || products.loading,
        error: suppliers.error || retailers.error || products.error,
    };
}
