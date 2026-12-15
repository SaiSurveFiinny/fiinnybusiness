import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/parse.dart';
import '../../core/tenant_path.dart';
import '../auth/auth_repository.dart';
import '../customers/customer.dart';
import '../subscription/subscription_repository.dart';
import 'models.dart';

typedef _Records = List<QueryDocumentSnapshot<Map<String, dynamic>>>;

class AnalyticsRepository {
  AnalyticsRepository(this._db, this._tenantId,
      {this.fetchOnlineChannel = true});

  final FirebaseFirestore _db;
  final String _tenantId;

  /// False for manufacturer-plan tenants — MANUFACTURER_SCREENS in the web's
  /// subscriptionPlans.ts never includes 'online_orders', so that collection
  /// is never written to and there's no point spending a read (or risking a
  /// permission-denied) fetching it.
  final bool fetchOnlineChannel;

  Stream<List<Bill>> watchBills() => _watchCollections([
        'salesOrders',
        if (fetchOnlineChannel) 'onlineOrders',
      ]).map((records) {
        final bills = [
          for (final doc in records['salesOrders']!)
            if (isLiveBill(doc.data()) && salesBusinessDay(doc.data()) != null)
              Bill.fromSalesOrder(doc.id, doc.data()),
          for (final doc in records['onlineOrders'] ?? const <Never>[])
            if (isLiveBill(doc.data()) &&
                recordBusinessDay(doc.data()['createdAt']) != null)
              Bill.fromOnlineOrder(doc.id, doc.data()),
        ];
        return bills..sort((a, b) => b.date.compareTo(a.date));
      });

  Stream<PositionSnapshot> watchPosition() => _watchCollections([
        'suppliers',
        'retailers',
        'salesOrders',
        'products',
        'purchaseOrders',
        'supplierInvoices',
        'supplierPayments',
      ]).map(_positionFromRecords);

  PositionSnapshot _positionFromRecords(Map<String, _Records> records) {
    final suppliers = records['suppliers']!;
    final retailers = records['retailers']!;
    final products = records['products']!;

    final supplierOutstanding = suppliers.fold<double>(
      0,
      (s, d) => s + asDouble(d.data()['outstandingBalance']),
    );

    // Manual Khata payments update bills without touching retailer counters.
    final customers = [
      for (final d in retailers)
        if (d.data()['deleted'] != true) Customer.fromDoc(d.id, d.data()),
    ];
    final index = CustomerIndex(customers);
    final ids = customers.map((c) => c.id).toSet();
    var unassignedDue = 0.0;
    final counterDues = <String, double>{};
    for (final doc in records['salesOrders']!) {
      final data = doc.data();
      if (!isLiveBill(data) || isB2bOrder(data)) continue;
      final id = index.owner(data);
      final outstanding = Bill.fromSalesOrder(doc.id, data).outstanding;
      if (id == null || !ids.contains(id)) {
        unassignedDue += outstanding;
      } else {
        counterDues[id] = (counterDues[id] ?? 0) + outstanding;
      }
    }
    final dues = <NamedAmount>[];
    var retailerOutstanding = unassignedDue;
    for (final d in retailers) {
      final data = d.data();
      if (data['deleted'] == true) continue;
      final due = data['channel'] == 'pos'
          ? counterDues[d.id] ?? 0.0
          : asDouble(data['totalSales']) - asDouble(data['totalPaid']);
      if (due <= 0) continue;
      retailerOutstanding += due;
      dues.add(NamedAmount(
        (data['name'] == null ? 'Unnamed' : str(data['name'])),
        due,
        retailerId: d.id,
        phone: str(data['number'] ?? data['phone']).trim(),
      ));
    }
    dues.sort((a, b) => b.amount.compareTo(a.amount));

    // Inventory value = farmer selling price × loose pieces (web parity).
    final inventoryValue = products.fold<double>(
      0,
      (s, d) =>
          s +
          asDouble(d.data()['loosePieces']) *
              asDouble(d.data()['sellingPrice']),
    );

    final purchaseFlow = [
      ..._datedAmounts(
        records['purchaseOrders']!,
        (data) => data['poDate'] ?? data['date'],
        (data) => data['totalAmount'] ?? data['amount'],
      ),
      ..._datedAmounts(
        records['supplierInvoices']!,
        (data) => data['invoiceDate'],
        (data) => data['netAmount'],
      ),
    ];
    final paymentFlow = _datedAmounts(
      records['supplierPayments']!,
      (data) => data['date'],
      (data) => data['amount'],
    );

    return PositionSnapshot(
      supplierOutstanding: supplierOutstanding,
      retailerOutstanding: retailerOutstanding,
      unassignedDue: unassignedDue,
      inventoryValue: inventoryValue,
      purchaseFlow: purchaseFlow,
      paymentFlow: paymentFlow,
      customerDues: dues,
    );
  }

  List<DatedAmount> _datedAmounts(
    _Records records,
    Object? Function(Map<String, dynamic>) dateValue,
    Object? Function(Map<String, dynamic>) amountValue,
  ) {
    final amounts = <DatedAmount>[];
    for (final doc in records) {
      final data = doc.data();
      final day = recordBusinessDay(dateValue(data) ?? data['createdAt']);
      if (day != null) {
        amounts.add(DatedAmount(day, asDouble(amountValue(data))));
      }
    }
    return amounts;
  }

  Stream<Map<String, _Records>> _watchCollections(List<String> names) =>
      Stream.multi((listener) {
        final current = <String, _Records>{};
        final subscriptions = names.map((name) {
          return tenantCollection(_db, _tenantId, name).snapshots().listen(
            (snapshot) {
              current[name] = snapshot.docs;
              if (current.length == names.length) listener.add(Map.of(current));
            },
            onError: listener.addError,
          );
        }).toList();
        listener.onCancel = () async {
          await Future.wait(subscriptions.map((sub) => sub.cancel()));
        };
      });
}

final analyticsRepositoryProvider = Provider<AnalyticsRepository?>((ref) {
  final user = ref.watch(appUserProvider).valueOrNull;
  if (user == null) return null;
  final subscription = ref.watch(subscriptionProvider).valueOrNull;
  return AnalyticsRepository(
    ref.watch(firestoreProvider),
    user.tenantId,
    fetchOnlineChannel: user.canViewAnalytics &&
        (subscription?.allowsScreen('online_orders') ?? false),
  );
});

final billsProvider = StreamProvider.autoDispose<List<Bill>>((ref) {
  final repo = ref.watch(analyticsRepositoryProvider);
  return repo?.watchBills() ?? Stream.value(const []);
});

final positionProvider = StreamProvider.autoDispose<PositionSnapshot?>((ref) {
  final repo = ref.watch(analyticsRepositoryProvider);
  return repo?.watchPosition() ?? Stream.value(null);
});
