import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukan_erp/app/app.dart';
import 'package:krishidukan_erp/app/app_actions.dart';
import 'package:krishidukan_erp/app/navigation.dart';
import 'package:krishidukan_erp/app/theme.dart';
import 'package:krishidukan_erp/core/access.dart';
import 'package:krishidukan_erp/core/roles.dart';
import 'package:krishidukan_erp/core/tenant_permissions.dart';
import 'package:krishidukan_erp/core/time_range.dart';
import 'package:krishidukan_erp/features/analytics/analytics_repository.dart';
import 'package:krishidukan_erp/features/analytics/bills_screen.dart';
import 'package:krishidukan_erp/features/analytics/models.dart';
import 'package:krishidukan_erp/features/auth/auth_repository.dart';
import 'package:krishidukan_erp/features/billing/order_history_screen.dart';
import 'package:krishidukan_erp/features/quick_actions/edit_quick_actions_screen.dart';
import 'package:krishidukan_erp/features/quick_actions/quick_actions_provider.dart';
import 'package:krishidukan_erp/features/subscription/subscription_repository.dart';
import 'package:krishidukan_erp/widgets/ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

AppUser _user(String role) => AppUser(
      uid: 'u1',
      email: 'owner@example.com',
      name: 'Test Owner',
      role: role,
      tenantId: 't1',
      businessName: 'Test Agro',
    );

TenantSubscription _plan(Set<String> screens) => TenantSubscription(
      status: SubStatus.active,
      planId: 'p',
      planName: 'Plan',
      screens: withCorollaryScreens(screens),
    );

/// A plan saved before the web started adding POS's companion screens.
final _oldPosPlan =
    _plan({'pos', 'analytics', 'worklist', 'inventory', 'expenses'});

/// No POS, so no order history either — the manufacturer tier.
final _noPosPlan = _plan({'analytics', 'worklist', 'inventory'});

Access _access(TenantSubscription plan, [String role = 'admin']) => Access(
      can: Capabilities.of(role),
      role: role,
      sub: plan,
      planLoaded: true,
      permissions: const TenantPermissions(),
    );

final _today = erpDay(DateTime.now());

Bill _bill(String id, Channel channel, PaymentState state,
        {double amount = 100, int daysAgo = 0, String name = 'Ramesh'}) =>
    Bill(
      id: id,
      number: id,
      customerName: name,
      channel: channel,
      amount: amount,
      amountPaid: state == PaymentState.paid ? amount : 0,
      paymentState: state,
      date: _today.subtract(Duration(days: daysAgo)),
      paymentMode: 'Cash',
    );

final _bills = [
  _bill('KA-3', Channel.b2c, PaymentState.paid),
  _bill('SIPL/2', Channel.b2b, PaymentState.partial, name: 'Sai Traders'),
  _bill('WEB-9', Channel.online, PaymentState.paid),
  _bill('KA-1', Channel.b2c, PaymentState.pending, daysAgo: 500),
];

Future<void> _pumpShell(WidgetTester tester, TenantSubscription plan,
    {String role = 'admin', Size size = const Size(400, 2600)}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [
      authStateProvider.overrideWith((_) => Stream.value(null)),
      appUserProvider.overrideWith((_) => Stream.value(_user(role))),
      subscriptionProvider.overrideWith((_) => Stream.value(plan)),
      tenantPermissionsProvider.overrideWithValue(const TenantPermissions()),
      billsProvider.overrideWith((_) => Stream.value(_bills)),
      positionProvider.overrideWith((_) => Stream.value(null)),
    ],
    child: MaterialApp(theme: buildTheme(), home: const HomeShell()),
  ));
  await tester.pump();
  await tester.pump(const Duration(seconds: 1));
}

Future<void> _settle(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(seconds: 1));
}

Finder _tile(String label) => find.widgetWithText(FeatureTile, label);

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  group('plan screens', () {
    test('a POS plan gets bills, order history, khata and online orders', () {
      final a = _access(_oldPosPlan);
      expect(a.bills, isTrue);
      expect(a.khata, isTrue);
      expect(a.onlineOrders, isTrue);
      expect(a.counterCustomers, isTrue);
      expect(tabsFor(a), contains(AppTab.bills));
    });

    test('a plan without POS gains nothing', () {
      expect(_access(_noPosPlan).bills, isFalse);
      expect(withCorollaryScreens({'worklist'}), {'worklist'});
    });

    test('shopkeepers are not offered web pages only managers can open', () {
      final a = _access(_oldPosPlan, 'shopkeeper');
      for (final p in ['/returns', '/quotations', '/expenses', '/warehouses']) {
        expect(a.webPage(p), isFalse, reason: p);
        expect(_access(_oldPosPlan).webPage(p), isTrue, reason: p);
      }
      expect(a.webPage('/order-history'), isTrue);
    });
  });

  group('actions', () {
    test('ids are unique, and a page with an app screen has no web twin', () {
      final actions = actionsFor(_access(_oldPosPlan));
      final ids = [for (final a in actions) a.id];
      expect(ids.toSet(), hasLength(ids.length));
      expect(ids, containsAll(defaultQuickActions));
      expect(ids, isNot(contains('web:/order-history')));
      expect(ids, contains('web:/quotations'));
    });

    test('nobody is offered what they cannot open', () {
      final ids = [
        for (final a in actionsFor(_access(_oldPosPlan, 'shopkeeper'))) a.id
      ];
      expect(ids, contains('order_history'));
      for (final id in ['pos', 'b2b', 'dues', 'expenses', 'web:/expenses']) {
        expect(ids, isNot(contains(id)));
      }
    });
  });

  test('choices are saved per login and reset clears them', () async {
    final a = QuickActionsNotifier('a');
    await a.save(['khata', 'pos']);
    final again = QuickActionsNotifier('a');
    final other = QuickActionsNotifier('b');
    await pumpEventQueue();
    expect(again.state, ['khata', 'pos']);
    expect(other.state, isNull);
    await again.reset();
    final after = QuickActionsNotifier('a');
    await pumpEventQueue();
    expect(after.state, isNull);
  });

  test('order history filters match the web', () {
    List<String> ids(List<Bill> l) => [for (final b in l) b.id];
    expect(ids(filterOrders(_bills)), ['KA-3', 'SIPL/2', 'KA-1']);
    expect(ids(filterOrders(_bills, type: OrderType.b2b)), ['SIPL/2']);
    expect(ids(filterOrders(_bills, payment: OrderPayment.pending)),
        ['SIPL/2', 'KA-1']);
    expect(ids(filterOrders(_bills, query: 'sai')), ['SIPL/2']);
    expect(ids(filterOrders(_bills, from: _today, to: _today)),
        ['KA-3', 'SIPL/2']);
  });

  test('bills of one day are ordered by when they were entered', () {
    Bill at(String id, int hour) => Bill.fromSalesOrder(id, {
          'grandTotal': 1,
          'invoiceDate': '2026-12-01',
          'createdAt': '2026-12-01T${hour.toString().padLeft(2, '0')}:00:00Z',
        });
    final list = [at('early', 5), at('late', 11), at('mid', 8)]
      ..sort(Bill.newestFirst);
    expect([for (final b in list) b.id], ['late', 'mid', 'early']);
  });

  testWidgets('"See all" on recent bills opens the Bills tab', (tester) async {
    await _pumpShell(tester, _oldPosPlan);
    final seeAll = find.descendant(
        of: find.widgetWithText(SectionHeader, 'Recent bills'),
        matching: find.text('See all'));
    await tester.tap(seeAll);
    await _settle(tester);
    expect(find.byType(BillsScreen).hitTestable(), findsOneWidget);
  });

  testWidgets('without a bills screen there is no dead "See all"',
      (tester) async {
    await _pumpShell(tester, _noPosPlan);
    expect(
        find.descendant(
            of: find.widgetWithText(SectionHeader, 'Recent bills'),
            matching: find.text('See all')),
        findsNothing);
  });

  testWidgets('remove and add a quick action from Home', (tester) async {
    await _pumpShell(tester, _oldPosPlan);
    expect(_tile('Business Position'), findsOneWidget);
    expect(_tile('Stock Movement'), findsNothing);

    await tester.tap(find.text('Edit'));
    await _settle(tester);
    await tester.tap(find.byTooltip('Remove Business Position'));
    await _settle(tester);
    await tester.tap(find.byTooltip('Add Stock Movement'));
    await _settle(tester);
    await tester.pageBack();
    await _settle(tester);

    expect(_tile('Business Position'), findsNothing);
    expect(_tile('Stock Movement'), findsOneWidget);
  });

  testWidgets('dragging reorders and Reset restores the defaults',
      (tester) async {
    await _pumpShell(tester, _oldPosPlan);
    await tester.tap(find.text('Edit'));
    await _settle(tester);
    final container = ProviderScope.containerOf(
        tester.element(find.byType(EditQuickActionsScreen)));
    List<String> ids() =>
        [for (final a in container.read(quickActionsProvider)) a.id];
    expect(ids(), defaultQuickActions);

    final handle = find.byIcon(Icons.drag_handle_rounded).first;
    final drag = await tester.startGesture(tester.getCenter(handle));
    await tester.pump(const Duration(milliseconds: 100));
    for (var i = 0; i < 7; i++) {
      await drag.moveBy(const Offset(0, 10));
      await tester.pump(const Duration(milliseconds: 50));
    }
    await drag.up();
    await _settle(tester);
    expect(ids().first, 'b2b');
    expect(ids().toSet(), defaultQuickActions.toSet());

    await tester.tap(find.text('Reset'));
    await _settle(tester);
    expect(ids(), defaultQuickActions);
  });

  testWidgets('order history opens and filters', (tester) async {
    await _pumpShell(tester, _oldPosPlan);
    await tester.tap(_tile('Order History'));
    await _settle(tester);
    final page = find.byType(OrderHistoryScreen);
    Finder inPage(String t) =>
        find.descendant(of: page, matching: find.textContaining(t));
    expect(inPage('3 bills'), findsOneWidget);
    expect(inPage('KA-1'), findsOneWidget); // 500 days old: no date cut-off
    expect(inPage('WEB-9'), findsNothing);
    await tester.tap(find.widgetWithText(ChoiceChip, 'B2B'));
    await _settle(tester);
    expect(inPage('1 bill'), findsOneWidget);
    expect(inPage('KA-1'), findsNothing);
  });

  // Home is wider here: the test font's square letters overflow its summary
  // card at 320, which real fonts don't.
  for (final (role, width) in [('admin', 400.0), ('shopkeeper', 320.0)]) {
    testWidgets('small phone, $role: menu, editor and history fit',
        (tester) async {
      await _pumpShell(tester, _oldPosPlan,
          role: role, size: Size(width, 640));
      tester.state<ScaffoldState>(find.byWidgetPredicate(
          (w) => w is Scaffold && w.drawer != null)).openDrawer();
      await _settle(tester);
      expect(_tile('Order History').hitTestable(), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, 'Edit').hitTestable());
      await _settle(tester);
      expect(find.text('Edit quick actions'), findsOneWidget);
      await tester.pageBack();
      await _settle(tester);
      tester.state<ScaffoldState>(find.byWidgetPredicate(
          (w) => w is Scaffold && w.drawer != null)).openDrawer();
      await _settle(tester);
      await tester.tap(_tile('Order History').hitTestable());
      await _settle(tester);
      expect(find.byType(OrderHistoryScreen), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }
}
