import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/auth/auth_repository.dart';
import '../features/subscription/subscription_repository.dart';
import 'roles.dart';
import 'tenant_permissions.dart';

/// Role (firestore.rules) AND plan (subscriptionPlans.ts) — the web applies
/// both gates to every route, so the app does too. Screen keys are the web's
/// AppScreen ids for the matching route in routePermissions.ts.
class Access {
  const Access(
      {required this.can,
      required this.sub,
      required this.planLoaded,
      required this.role,
      required this.permissions});

  final Capabilities can;
  final TenantSubscription? sub;

  /// False while tenantSubscriptions is still loading — callers show a
  /// spinner rather than a "not in your plan" message that flips a second
  /// later.
  final bool planLoaded;

  final String role;
  final TenantPermissions permissions;

  bool screen(String id) =>
      (sub?.allowsScreen(id) ?? false) && permissions.screen(role, id);
  bool feature(String id) =>
      (sub?.allowsFeature(id) ?? false) && permissions.feature(role, id);
  bool group(String id) => sub?.allowsFeatureGroup(id) ?? false;

  /// Field Sales is a paid add-on (web: subscriptionCatalog.ts 'fieldSales').
  bool get _fieldSalesPlan => sub?.allowsAddon('fieldSales') ?? false;

  /// Rep workspace (web /field-sales): the sales role only.
  bool get fieldSales => role == 'sales' && _fieldSalesPlan;

  /// Manager view (web /sales-team): the business's admins and analysts.
  bool get salesTeam => (role == 'admin' || role == 'analyst') && _fieldSalesPlan;

  bool get worklist =>
      screen('worklist') &&
      group('worklist') &&
      feature('navbar.worklist.view');
  bool get partners => worklist && feature('worklist.partners.view');
  bool get profiles => partners && feature('worklist.retailerProfile.view');
  bool get counterCustomers =>
      screen('customers') ||
      (screen('pos') && feature('posBilling.customers.view'));
  bool get pos => can.canBill && webPage('/pos');
  bool get b2b => can.canBill && webPage('/b2b-invoice');
  bool get anyBilling => pos || b2b;
  bool get products => can.canViewProducts && webPage('/rates');
  bool get customers => can.canViewCustomers && (partners || counterCustomers);
  bool get analytics => can.canViewAnalytics && webPage('/analytics');
  bool get khata => can.canCollectKhata && webPage('/digital-khata');
  bool get stockMovements =>
      can.canEditProducts &&
      screen('inventory') &&
      feature('inventory.stockMovements.view');
  bool get expenses => can.canViewAnalytics && webPage('/expenses');
  bool get suppliers =>
      can.canViewAnalytics &&
      webPage('/supplier-ledger') &&
      feature('supplierLedger.suppliers.view');
  bool get onlineOrders => can.canViewAnalytics && screen('online_orders');
  bool get bills => can.canViewBills && webPage('/order-history');

  /// Routes App.tsx opens to admins and analysts only, whatever the matrix says.
  static const _managerPages = {
    '/onboarding',
    '/quotations',
    '/delivery-challans',
    '/dispatch',
    '/warehouses',
    '/returns',
    '/expenses',
  };

  // Browser-only shortcuts follow the same screen and section grants as the ERP.
  bool webPage(String path) {
    if (role == 'sales' && path != '/worklist') return false;
    if (_managerPages.contains(path) && !can.canViewAnalytics) return false;
    return switch (path) {
      '/worklist' => worklist,
      '/onboarding' => partners && feature('worklist.partners.create'),
      '/b2b-invoice' => worklist &&
          ((partners && feature('worklist.partners.newB2BInvoice')) ||
              (feature('worklist.invoices.view') &&
                  feature('worklist.invoices.create'))),
      '/payment-reminders' => worklist && feature('worklist.reminders.view'),
      '/payment-links' || '/quotations' || '/delivery-challans' => worklist,
      '/supplier-ledger' || '/supplier-invoice' => screen('worklist') &&
          group('supplierLedger') &&
          feature('navbar.supplierLedger.view'),
      '/pos' => screen('pos') &&
          feature('navbar.pos.view') &&
          feature('posBilling.billing.view'),
      '/returns' => screen('pos') && feature('posBilling.salesReturns.view'),
      '/digital-khata' => screen('khata') && feature('posBilling.khata.view'),
      '/order-history' =>
        screen('order_history') && feature('posBilling.orderHistory.view'),
      '/customers' => screen('customers'),
      '/rates' => screen('inventory') &&
          feature('navbar.inventory.view') &&
          feature('inventory.productMaster.view'),
      '/inventory-batches' =>
        screen('inventory') && feature('inventory.registers.view'),
      '/warehouses' => screen('inventory'),
      '/barcode' => screen('inventory') && feature('navbar.barcode.view'),
      '/dispatch' => screen('dispatch'),
      '/online-orders' => screen('online_orders'),
      '/reports' => screen('analytics') &&
          group('reports') &&
          feature('navbar.reports.view'),
      '/analytics' => screen('analytics') && feature('navbar.analytics.view'),
      '/expenses' => screen('expenses') && feature('navbar.expenses.view'),
      '/settings' => screen('settings'),
      _ => false,
    };
  }
}

final accessProvider = Provider<Access?>((ref) {
  final user = ref.watch(appUserProvider).valueOrNull;
  if (user == null) return null;
  final permissions = ref.watch(tenantPermissionsProvider);
  final sub = ref.watch(subscriptionProvider);
  if (permissions == null || sub.isLoading) return null;
  return Access(
    can: user.can,
    role: user.role == 'master' ? 'admin' : user.role,
    permissions: permissions,
    sub: sub.valueOrNull,
    planLoaded: sub.hasValue || sub.hasError,
  );
});
