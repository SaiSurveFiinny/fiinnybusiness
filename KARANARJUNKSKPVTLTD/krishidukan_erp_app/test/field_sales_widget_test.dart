import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukan_erp/app/theme.dart';
import 'package:krishidukan_erp/features/auth/auth_repository.dart';
import 'package:krishidukan_erp/features/customers/customer.dart';
import 'package:krishidukan_erp/features/customers/customers_repository.dart';
import 'package:krishidukan_erp/features/field_sales/field_sales_models.dart';
import 'package:krishidukan_erp/features/field_sales/field_sales_repository.dart';
import 'package:krishidukan_erp/features/field_sales/field_sales_screen.dart';
import 'package:krishidukan_erp/features/field_sales/sales_team_screen.dart';

/// Renders both Field Sales screens with fixed data (no Firebase) and checks
/// what each person sees, on a normal and a small phone.

const _rep = AppUser(
  uid: 'rep1',
  email: 'rep@example.com',
  name: 'Suresh Patil',
  role: 'sales',
  tenantId: 'tenant_agri',
  businessName: 'Agri Mass',
);

final _today = istDateKey();
final _now = Timestamp.now();

final _sessions = [
  DaySession.fromDoc('s1', {
    'salesExecutiveId': 'rep1',
    'salesExecutiveName': 'Suresh Patil',
    'dateKey': _today,
    'status': 'open',
    'startedAt': _now,
    'startLocation': {'lat': 19.99, 'lng': 73.78, 'accuracy': 8},
    'visitCount': 2,
  }),
  DaySession.fromDoc('s0', {
    'salesExecutiveId': 'rep2',
    'salesExecutiveName': 'Anil Jadhav with a rather long name for small phones',
    'dateKey': istDaysAgo(1),
    'status': 'closed',
    'startedAt': _now,
    'endedAt': _now,
    'startLocation': {'lat': 19.99, 'lng': 73.78},
    'endLocation': {'lat': 20.05, 'lng': 73.80},
    'distanceKm': 42.5,
    'visitCount': 6,
  }),
];

final _visits = [
  SalesVisit.fromDoc('v1', {
    'salesExecutiveId': 'rep1',
    'salesExecutiveName': 'Suresh Patil',
    'sessionId': 's1',
    'dateKey': _today,
    'partyType': 'customer',
    'partyId': 'r1',
    'partyName': 'Shree Krishi Seva Kendra, Pimpalgaon Baswant',
    'purpose': 'order',
    'orderValue': 18500,
    'collectedAmount': 5000,
    'notes': 'Wants 20 bags urea next week.',
    'followUpDate': istDaysAgo(-3),
    'location': {'lat': 20.0, 'lng': 73.79},
    'visitedAt': _now,
  }),
  SalesVisit.fromDoc('v2', {
    'salesExecutiveId': 'rep1',
    'salesExecutiveName': 'Suresh Patil',
    'sessionId': 's1',
    'dateKey': _today,
    'partyType': 'lead',
    'partyId': 'l1',
    'partyName': 'New Agro Centre',
    'purpose': 'new_pitch',
    'leadStatus': 'interested',
    'visitedAt': _now,
  }),
];

final _leads = [
  SalesLead.fromDoc('l1', {
    'salesExecutiveId': 'rep1',
    'salesExecutiveName': 'Suresh Patil',
    'name': 'New Agro Centre',
    'contactPerson': 'Ramesh',
    'phone': '9800000000',
    'area': 'Niphad',
    'status': 'interested',
    'active': true,
  }),
];

final _expenses = [
  SalesExpense.fromDoc('e1', {
    'salesExecutiveId': 'rep1',
    'salesExecutiveName': 'Suresh Patil',
    'dateKey': _today,
    'category': 'fuel',
    'amount': 350,
    'note': 'Petrol',
    'status': 'pending',
  }),
];

Widget _app(Widget home, AppUser user, {List<DaySession>? sessions}) => ProviderScope(
      overrides: [
        authStateProvider.overrideWith((ref) => Stream.value(null)),
        appUserProvider.overrideWith((ref) => Stream.value(user)),
        fieldSalesRepositoryProvider.overrideWithValue(null),
        customersProvider.overrideWith((ref) => Stream.value(const [
              Customer(id: 'r1', name: 'Shree Krishi Seva Kendra', phone: '9800000001', district: 'Nashik'),
            ])),
        fsSessionsProvider.overrideWith((ref, _) => Stream.value(sessions ?? _sessions)),
        fsVisitsProvider.overrideWith((ref, _) => Stream.value(_visits)),
        fsLeadsProvider.overrideWith((ref, _) => Stream.value(_leads)),
        fsExpensesProvider.overrideWith((ref, _) => Stream.value(_expenses)),
        fsAttendanceProvider.overrideWith((ref, _) => Stream.value(const <SalesAttendance>[])),
        fsRepsProvider.overrideWith((ref) async => const [Rep('rep1', 'Suresh Patil'), Rep('rep2', 'Anil Jadhav')]),
      ],
      child: MaterialApp(theme: buildTheme(), home: Scaffold(body: home)),
    );

void main() {
  for (final (label, size, ratio) in [('normal phone', const Size(1080, 2400), 2.6), ('320dp phone', const Size(640, 1136), 2.0)]) {
    testWidgets('rep workspace on a $label', (tester) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = ratio;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(_app(const FieldSalesScreen(), _rep));
      await tester.pumpAndSettle();

      expect(find.textContaining('Day in progress'), findsOneWidget);
      expect(find.text('End day'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Shree Krishi Seva Kendra, Pimpalgaon Baswant'), 200,
          scrollable: find.byType(Scrollable).last);
      for (final t in ['Leads', 'Attendance', 'Expenses', 'History', 'Today']) {
        await tester.ensureVisible(find.text(t));
        await tester.tap(find.text(t));
        await tester.pumpAndSettle();
      }
      expect(tester.takeException(), isNull);
    });

    testWidgets('owner Sales Team on a $label', (tester) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = ratio;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(_app(const SalesTeamScreen(), _rep));
      await tester.pumpAndSettle();

      expect(find.text('On field'), findsOneWidget);
      for (final t in ['Day routes', 'Visits', 'Leads', 'Expenses (1)', 'Attendance', 'Overview']) {
        await tester.ensureVisible(find.text(t));
        await tester.tap(find.text(t));
        await tester.pumpAndSettle();
      }
      await tester.ensureVisible(find.text('Expenses (1)'));
      await tester.tap(find.text('Expenses (1)'));
      await tester.pumpAndSettle();
      // No repository in this test, so the claim shows without Approve/Reject.
      expect(find.textContaining('Fuel'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('Log visit and Add lead forms fit a 320dp phone', (tester) async {
    tester.view.physicalSize = const Size(640, 1136);
    tester.view.devicePixelRatio = 2.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app(const FieldSalesScreen(), _rep));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Log visit'));
    await tester.pumpAndSettle();
    expect(find.text('Shree Krishi Seva Kendra'), findsOneWidget);
    await tester.tap(find.text('Lead').last);
    await tester.pumpAndSettle();
    expect(find.text('New Agro Centre'), findsOneWidget);
    expect(find.text('Lead status'), findsOneWidget);
    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Leads'));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(FloatingActionButton));
    await tester.pumpAndSettle();
    expect(find.text('Shop / business name *'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('two closed sessions on one day: Today shows the latest', (tester) async {
    DaySession closed(String id, int hour, double km) => DaySession.fromDoc(id, {
          'salesExecutiveId': 'rep1',
          'salesExecutiveName': 'Suresh Patil',
          'dateKey': _today,
          'status': 'closed',
          'startedAt': Timestamp.fromDate(DateTime.now().subtract(Duration(hours: hour))),
          'endedAt': Timestamp.fromDate(DateTime.now().subtract(Duration(hours: hour - 1))),
          'distanceKm': km,
        });
    // Store order is arbitrary; the older session comes first here on purpose.
    await tester.pumpWidget(_app(const FieldSalesScreen(), _rep,
        sessions: [closed('old', 6, 3.0), closed('new', 2, 39.7)]));
    await tester.pumpAndSettle();
    expect(find.textContaining('39.7 km'), findsOneWidget);
    expect(find.textContaining('· 3.0 km'), findsNothing);
  });
}
