import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/access.dart';
import '../core/erp_links.dart';
import '../features/analytics/business_type.dart';
import '../features/billing/b2b_invoice_screen.dart';
import '../features/billing/order_history_screen.dart';
import '../features/billing/pos_screen.dart';
import '../features/business/expenses_screen.dart';
import '../features/business/online_orders_screen.dart';
import '../features/business/stock_movements_screen.dart';
import '../features/business/suppliers_screen.dart';
import '../features/khata/khata_screen.dart';
import '../features/portal_access/portal_access_repository.dart';
import '../features/portal_access/portal_access_screen.dart';
import 'navigation.dart';
import 'tab_screens.dart';

/// Something a person can open from a shortcut: a screen in this app, or a
/// web-ERP page for what the app doesn't have yet. [id] is what gets saved
/// when someone customises their quick actions — never rename one.
class AppAction {
  const AppAction(this.id, this.label, this.icon, this.open,
      {this.webPath, this.external = false});

  final String id;
  final String label;
  final IconData icon;
  final void Function(BuildContext context, WidgetRef ref) open;

  /// The web-ERP route this screen stands in for.
  final String? webPath;

  /// Opens the browser instead of an app screen.
  final bool external;
}

/// Opens [tab] wherever it lives for this person: switched in place when it's
/// one of the shell's tabs, otherwise as a page with a back arrow.
void openTab(BuildContext context, WidgetRef ref, AppTab tab) {
  final access = ref.read(accessProvider);
  if (access != null && stackTabsFor(access).contains(tab)) {
    ref.read(currentTabProvider.notifier).state = tab;
  } else {
    _push(context, TabPage(tab));
  }
}

void _push(BuildContext context, Widget screen) => Navigator.of(context)
    .push(MaterialPageRoute<void>(builder: (_) => screen));

/// App screens this role + plan may open.
List<AppAction> _appScreens(Access a, bool canInviteRetailers) => [
      if (a.pos)
        AppAction('pos', 'New POS Bill', Icons.add_shopping_cart_rounded,
            (c, _) => _push(c, const PosScreen()),
            webPath: '/pos'),
      if (a.b2b)
        AppAction('b2b', 'New B2B Invoice', Icons.note_add_outlined,
            (c, _) => _push(c, const B2bInvoiceScreen()),
            webPath: '/b2b-invoice'),
      if (a.bills) ...[
        AppAction('order_history', 'Order History', Icons.history_rounded,
            (c, _) => _push(c, const OrderHistoryScreen()),
            webPath: '/order-history'),
        AppAction('all_bills', 'All Bills', Icons.receipt_long_outlined,
            (_, ref) => openBills(ref)),
        AppAction(
            'unpaid_bills',
            'Unpaid Bills',
            Icons.pending_actions_outlined,
            (_, ref) => openBills(ref, status: BillStatusFilter.unpaid)),
      ],
      if (a.khata)
        AppAction('khata', 'Khata (Udhari)', Icons.menu_book_outlined,
            (c, _) => _push(c, const KhataScreen()),
            webPath: '/digital-khata'),
      if (a.analytics) ...[
        AppAction(
            'dues',
            'Customer Dues',
            Icons.account_balance_wallet_outlined,
            (c, ref) => openTab(c, ref, AppTab.dues)),
        AppAction(
            'business',
            'Business Position',
            Icons.store_mall_directory_outlined,
            (c, ref) => openTab(c, ref, AppTab.business)),
      ],
      if (a.customers)
        AppAction('customers', 'Customers', Icons.people_alt_outlined,
            (c, ref) => openTab(c, ref, AppTab.customers),
            webPath: '/customers'),
      if (a.products)
        AppAction('stock', 'Items & Stock', Icons.inventory_2_outlined,
            (c, ref) => openTab(c, ref, AppTab.stock),
            webPath: '/rates'),
      if (a.stockMovements)
        AppAction('stock_movement', 'Stock Movement', Icons.swap_vert_rounded,
            (c, _) => _push(c, const StockMovementsScreen())),
      if (a.suppliers)
        AppAction('suppliers', 'Supplier Ledger', Icons.local_shipping_outlined,
            (c, _) => _push(c, const SuppliersScreen()),
            webPath: '/supplier-ledger'),
      if (a.expenses)
        AppAction('expenses', 'Expenses', Icons.receipt_outlined,
            (c, _) => _push(c, const ExpensesScreen()),
            webPath: '/expenses'),
      if (a.onlineOrders)
        AppAction('online_orders', 'Online Orders', Icons.shopping_bag_outlined,
            (c, _) => _push(c, const OnlineOrdersScreen()),
            webPath: '/online-orders'),
      if (a.fieldSales)
        AppAction('field_sales', 'Field Sales', Icons.location_on_outlined,
            (c, ref) => openTab(c, ref, AppTab.field)),
      if (a.salesTeam)
        AppAction('sales_team', 'Sales Team', Icons.groups_2_outlined,
            (c, ref) => openTab(c, ref, AppTab.team)),
      if (canInviteRetailers)
        AppAction('portal_access', 'Retailer Access', Icons.storefront_outlined,
            (c, _) => _push(c, const PortalAccessScreen())),
    ];

/// Every action this person can use: app screens first, then the web pages
/// the app has no screen for.
List<AppAction> actionsFor(Access access,
    {TenantBusinessType type = TenantBusinessType.unknown,
    bool canInviteRetailers = false}) {
  final screens = _appScreens(access, canInviteRetailers);
  final covered = {for (final s in screens) s.webPath};
  return [
    ...screens,
    for (final g in erpFeatureGroups)
      for (final f in g.features)
        if (!covered.contains(f.path) &&
            access.webPage(f.path) &&
            erpFeatureVisible(f, type))
          AppAction('web:${f.path}', f.label, f.icon,
              (c, _) => openErp(c, f.path),
              webPath: f.path, external: true),
  ];
}

final appActionsProvider = Provider<List<AppAction>>((ref) {
  final access = ref.watch(accessProvider);
  if (access == null) return const [];
  return actionsFor(access,
      type: ref.watch(businessTypeProvider),
      canInviteRetailers: ref.watch(canInviteRetailersProvider) == true);
});

/// Opens the app's own screen for a web route, or the web page itself when
/// the app has none (or this person can't use it).
void openFeature(BuildContext context, WidgetRef ref, String webPath) {
  final action = ref
      .read(appActionsProvider)
      .where((a) => a.webPath == webPath)
      .firstOrNull;
  action == null ? openErp(context, webPath) : action.open(context, ref);
}
