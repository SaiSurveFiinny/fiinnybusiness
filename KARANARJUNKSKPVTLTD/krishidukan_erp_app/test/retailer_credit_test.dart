import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukan_erp/features/billing/billing_math.dart';
import 'package:krishidukan_erp/features/billing/billing_repository.dart';
import 'package:krishidukan_erp/features/billing/retailer_credit.dart';

void main() {
  test('Blank, zero and invalid credit settings', () {
    expect(RetailerCredit.validate(''), isNull);
    expect(RetailerCredit.validate('0'), isNull);
    for (final input in ['-1', 'NaN', '1e4', '0.001', '100000000001']) {
      expect(RetailerCredit.validate(input), isNotNull);
    }
    expect(
        RetailerCredit.read({'creditLimit': 0, 'creditLimitType': 'hard'})!
            .exceeds(0, 0.01),
        isTrue);
    expect(RetailerCredit.read({'creditLimit': 0}), isNull);
  });
  test('Account advances, returns, cash and exact limit', () {
    final balance = partnerBalance([
      {'invoiceType': 'B2B_GST', 'grandTotal': 80, 'returnTotal': 30},
      {'grandTotal': 500, 'status': 'cancelled'},
      {'grandTotal': 100, 'deleted': true},
      {'grandTotal': 300, 'status': 'refunded'},
    ], [
      {'amount': '70'}
    ]);
    expect(balance, -20);
    const credit = RetailerCredit(100, true);
    expect(credit.exceeds(balance, 120), isFalse);
    expect(credit.exceeds(balance, 120.01), isTrue);
    expect(credit.exceeds(200, 0), isFalse);
  });
  test('Draft rows recalculate gross and retain web-only fields', () {
    final line = B2bLine.fromDraft({
      'rate': '50',
      'quantity': '2',
      'discountPct': '15',
      'gstPct': '5',
      'itemDescription': 'Seeds',
      'grossAmount': 999,
      'hsnCode': '0012'
    });
    expect(line.toDraft()['hsnCode'], '0012');
    expect(line.gross, 85);
    expect(b2bTotals([line], discount: 5).netAmount, 80);
  });
  test('A deleted, moved or stale draft cannot be invoiced', () {
    final draft = InvoiceDraft('a', {'retailerId': 'r'});
    draft.check({'retailerId': 'r'});
    expect(() => draft.check(null), throwsA(isA<BillingException>()));
    expect(() => draft.check({'retailerId': 's'}),
        throwsA(isA<BillingException>()));
    expect(() => draft.check({'retailerId': 'r', 'revision': 1}),
        throwsA(isA<BillingException>()));
  });
}
