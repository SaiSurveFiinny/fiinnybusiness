import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukan_erp/core/time_range.dart';
import 'package:krishidukan_erp/features/analytics/metrics.dart';
import 'package:krishidukan_erp/features/analytics/models.dart';

void main() {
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
