import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukan_erp/core/time_range.dart';
import 'package:krishidukan_erp/features/analytics/metrics.dart';
import 'package:krishidukan_erp/features/analytics/analytics_repository.dart';
import 'package:krishidukan_erp/features/customers/customer.dart';
import 'package:krishidukan_erp/features/analytics/models.dart';

void main() {
  test('partner credits stay on account and unlinked invoices stay separate',
      () {
    final data = jsonDecode(
        File('../tests/fixtures/receivables.json').readAsStringSync());
    final payments = (data['payments'] as Map<String, dynamic>)
        .map((k, v) => MapEntry(k, (v as num).toDouble()));
    final balances = customerReceivables(
      orders: (data['orders'] as List).cast<Map<String, dynamic>>(),
      index: CustomerIndex(const []),
      customerIds: payments.keys.toSet(),
      payments: payments,
    );
    expect(balances.byCustomer['a'], 72);
    expect(balances.byCustomer['c'], 1370);
    expect(balances.partner, 14672);
    expect(balances.credit, 2503);
    expect(balances.pos, 400);
    expect(balances.unlinked, 4492);
    expect(balances.total, 19564);
  });
  final fixture = jsonDecode(
    File('../tests/fixtures/analytics-bills.json').readAsStringSync(),
  ) as Map<String, dynamic>;

  for (final item in fixture['bills'] as List) {
    final id = item['id'] as String;
    final order = item['order'] as Map<String, dynamic>;
    final expected = item['expected'];
    test(id, () {
      final bill = isLiveBill(order) && salesBusinessDay(order) != null
          ? Bill.fromSalesOrder(id, order)
          : null;
      expect(
        bill == null
            ? null
            : {
                'channel': bill.channel == Channel.b2b ? 'b2b' : 'pos',
                'date': bill.date.toIso8601String().split('T').first,
                'gross': bill.amount,
                'net': bill.netSales,
                'applied': bill.appliedPaid,
                'paid': bill.amountPaid,
                'outstanding': bill.outstanding,
                'state': bill.paymentState.name,
              },
        expected,
      );
    });
  }

  test('online bill amount, received payment and same-day date range', () {
    final online = fixture['online'];
    final bill = Bill.fromOnlineOrder('online', online['order']);
    final expected = online['expected'];
    expect(bill.date.toIso8601String().split('T').first, expected['date']);
    expect(bill.amount, expected['gross']);
    expect(bill.amountPaid, expected['paid']);
    expect(bill.outstanding, expected['outstanding']);
    final day = DateTime(2026, 12, 11);
    final window = DateWindow.forRange(
      TimeRange.custom,
      customFrom: day,
      customTo: day,
    );
    expect(window.contains(bill.date), isTrue);
    expect(window.contains(DateTime.utc(2026, 12, 10)), isFalse);
  });

  test('returned sales reconcile by day, customer, channel and payment', () {
    final bills = [
      for (final raw in fixture['bills'] as List)
        if (['full-refund', 'credit-note', 'overpaid'].contains(raw['id']))
          Bill.fromSalesOrder(raw['id'], raw['order']),
      Bill.fromOnlineOrder('online', {
        'amount': 320,
        'returnTotal': 120,
        'paymentStatus': 'Paid',
        'createdAt': '2026-12-10T08:00:00Z',
      }),
    ];
    final totals = computeMetrics(bills);
    expect(totals.byChannel[Channel.b2c], 0);
    expect(totals.byChannel[Channel.b2b], 1224.75);
    expect(totals.byChannel[Channel.online], 200);
    expect(totals.total, 1424.75);
    expect(totals.collected, 874.75);
    expect(totals.outstanding, 550);
    expect(totals.paidCount, 2);
    expect(totals.partialCount, 1);
    expect(totals.trend.single.total, totals.total);
    expect(totals.topCustomers.fold<double>(0, (sum, c) => sum + c.amount),
        totals.total);
  });

  test('totals include every bill in a large period', () {
    final item = fixture['bills'][0];
    final bills = List.generate(
      601,
      (index) => Bill.fromSalesOrder('$index', item['order']),
    );
    final totals = computeMetrics(bills);
    expect(totals.billCount, 601);
    expect(totals.total, 901500);
    expect(totals.collected, 240400);
    expect(totals.outstanding, 661100);
  });

  test('reports partial online payments without inventing missing amounts', () {
    final bill = Bill.fromOnlineOrder('online-partial', {
      'amount': 320,
      'paymentStatus': 'Partial',
      'createdAt': '2026-12-10T18:35:00Z',
    });
    final totals = computeMetrics([bill]);
    expect(bill.paymentState, PaymentState.partial);
    expect(totals.paymentAmountsMissing, isTrue);
    expect(totals.total, 320);
  });
}
