// Retailer requirement for B2B GST invoices.
//
// A NEW invoice must be billed to a saved retailer: one picked from the
// Customer Details → Name search (or matched by phone / opened from a
// retailer's page), including a retailer just added through Onboard New
// Retailer. Typing a name sets only `buyerName` and clears `retailerId`, so it
// never satisfies this — the retailerId must also exist in the tenant's
// retailers list.
//
// Editing a SAVED invoice is exempt: older invoices may have no retailerId,
// and editing them must keep working as before.
export function getB2BRetailerError(args: {
    isEditing: boolean;
    retailerId: string;
    buyerName: string;
    retailers: ReadonlyArray<{ id: string }>;
}): string | null {
    const { isEditing, retailerId, buyerName, retailers } = args;
    if (isEditing) return null;
    if (retailerId && retailers.some(r => r.id === retailerId)) return null;
    const typed = buyerName.trim();
    return typed
        ? `"${typed}" is not a saved retailer. Select it from the Customer Details → Name suggestions, or add it with Onboard New Retailer and then select it.`
        : 'Select a retailer in Customer Details → Name, or add one with Onboard New Retailer and then select it.';
}
