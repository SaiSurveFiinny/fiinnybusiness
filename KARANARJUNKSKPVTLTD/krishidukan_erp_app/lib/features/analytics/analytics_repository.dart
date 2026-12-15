import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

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
      ], watchPayments: true)
          .map(_positionFromRecords);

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
    final balances = customerReceivables(
      orders: records['salesOrders']!.map((doc) => doc.data()),
      index: index,
      customerIds: customers.map((c) => c.id).toSet(),
      payments: {
        for (final c in customers)
          if (!c.isPosCustomer)
            c.id: records['payments/${c.id}']!.fold<double>(
                0, (acc, p) => acc + asDouble(p.data()['amount'])),
      },
    );
    final dues = [
      for (final customer in customers)
        if ((balances.byCustomer[customer.id] ?? 0) > 0)
          NamedAmount(customer.name, balances.byCustomer[customer.id]!,
              retailerId: customer.id, phone: customer.phone),
    ];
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
      retailerOutstanding: balances.total,
      unassignedDue: balances.unmatchedPos,
      partnerDue: balances.partner,
      unlinkedDue: balances.unlinked,
      posDue: balances.pos,
      partnerCredit: balances.credit,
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

  Stream<Map<String, _Records>> _watchCollections(List<String> names,
          {bool watchPayments = false}) =>
      Stream.multi((listener) {
        final current = <String, _Records>{};
        final partners =
            <String, StreamSubscription<QuerySnapshot<Map<String, dynamic>>>>{};
        var active = true;

        void publish() {
          if (active && current.length == names.length + partners.length) {
            listener.add(Map.of(current));
          }
        }

        // Only the position view needs account payments. Keep a subscription
        // while a partner is active, including across name and balance edits.
        void syncPartners(_Records people) {
          final ids = {
            for (final p in people)
              if (p.data()['deleted'] != true && p.data()['channel'] != 'pos')
                p.id,
          };
          for (final id in partners.keys.toSet().difference(ids)) {
            partners.remove(id)!.cancel();
            current.remove('payments/$id');
          }
          for (final id in ids.difference(partners.keys.toSet())) {
            partners[id] = tenantCollection(_db, _tenantId, 'retailers')
                .doc(id)
                .collection('payments')
                .snapshots()
                .listen((snapshot) {
              current['payments/$id'] = snapshot.docs;
              publish();
            }, onError: listener.addError);
          }
        }

        final subscriptions = names.map((name) {
          return tenantCollection(_db, _tenantId, name).snapshots().listen(
            (snapshot) {
              current[name] = snapshot.docs;
              if (watchPayments && name == 'retailers') {
                syncPartners(snapshot.docs);
              }
              publish();
            },
            onError: listener.addError,
          );
        }).toList();
        listener.onCancel = () async {
          active = false;
          await Future.wait([...subscriptions, ...partners.values]
              .map((sub) => sub.cancel()));
        };
      });
}

/// Bills show the payment applied to each invoice. Partner balances instead
/// include all account payments, even when a payment isn't assigned to a bill.
({
  double total,
  double partner,
  double pos,
  double credit,
  double unlinked,
  double unmatchedPos,
  Map<String, double> byCustomer
}) customerReceivables({
  required Iterable<Map<String, dynamic>> orders,
  required CustomerIndex index,
  required Set<String> customerIds,
  required Map<String, double> payments,
}) {
  var partner = 0, pos = 0, credit = 0, unlinked = 0, unmatchedPos = 0;
  final byCustomer = <String, int>{};
  final sales = <String, int>{};
  for (final order in orders) {
    if (!isLiveBill(order)) continue;
    final bill = Bill.fromSalesOrder('', order);
    final due = (bill.outstanding * 100).round();
    final id = index.owner(order);
    if (bill.channel == Channel.b2b) {
      if (id == null || !payments.containsKey(id)) {
        unlinked += due;
      } else {
        sales[id] = (sales[id] ?? 0) + (bill.netSales * 100).round();
      }
    } else {
      pos += due;
      if (id == null || !customerIds.contains(id)) {
        unmatchedPos += due;
      } else {
        byCustomer[id] = (byCustomer[id] ?? 0) + due;
      }
    }
  }
  for (final entry in payments.entries) {
    final due = (sales[entry.key] ?? 0) - (entry.value * 100).round();
    if (due < 0) {
      credit -= due;
    } else {
      partner += due;
      byCustomer[entry.key] = (byCustomer[entry.key] ?? 0) + due;
    }
  }
  return (
    total: (partner + pos + unlinked) / 100,
    partner: partner / 100,
    pos: pos / 100,
    credit: credit / 100,
    unlinked: unlinked / 100,
    unmatchedPos: unmatchedPos / 100,
    byCustomer: byCustomer.map((key, value) => MapEntry(key, value / 100))
  );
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
  if (ref.watch(appUserProvider).valueOrNull?.can.canViewPayments != true) {
    return Stream.value(null);
  }
  return repo?.watchPosition() ?? Stream.value(null);
});
