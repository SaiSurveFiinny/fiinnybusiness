import 'dart:math' as math;
import '../../core/parse.dart';
import '../analytics/models.dart' show isLiveBill;

class RetailerCredit {
  const RetailerCredit(this.limit, this.hard);
  final double limit;
  final bool hard;

  static RetailerCredit? read(Map<String, dynamic> data) {
    final amount = double.tryParse(data['creditLimit'].toString());
    final type = data['creditLimitType'];
    if (amount == null ||
        !amount.isFinite ||
        amount < 0 ||
        (type != 'hard' && type != 'soft')) {
      return null;
    }
    return RetailerCredit(amount, type == 'hard');
  }

  static String? validate(String? input) {
    final value = input?.trim() ?? '';
    if (value.isEmpty) return null;
    if (!RegExp(r'^\d+(\.\d{1,2})?$').hasMatch(value) ||
        double.parse(value) > 100000000000) {
      return 'Enter 0 to 100000000000 with up to two decimal places';
    }
    return null;
  }

  bool exceeds(double balance, double added) =>
      (balance + added).roundPaise > limit.roundPaise &&
      (balance + added).roundPaise > balance.roundPaise;
}

extension on double {
  int get roundPaise => (this * 100).round();
}

// Preserve advance payments until the proposed invoice has been added.
// Matches computeRetailerFinancials, including its B2B-only credit notes.
double partnerBalance(Iterable<Map<String, dynamic>> orders,
    Iterable<Map<String, dynamic>> payments) {
  var sales = 0;
  for (final order in orders.where(isLiveBill)) {
    final status = str(order['status']).trim().toLowerCase();
    if (const {'returned', 'refunded', 'fully_returned', 'fully_refunded'}
        .contains(status)) {
      continue;
    }
    final gross =
        dbl(order['grandTotal'] ?? order['netAmount'] ?? order['totalAmount']);
    final returned =
        order['invoiceType'] == 'B2B_GST' ? dbl(order['returnTotal']) : 0.0;
    sales += math.max(0, gross.roundPaise - math.max(0, returned.roundPaise));
  }
  final paid = payments.fold<double>(0, (sum, p) => sum + dbl(p['amount']));
  return (sales - paid.roundPaise) / 100;
}
