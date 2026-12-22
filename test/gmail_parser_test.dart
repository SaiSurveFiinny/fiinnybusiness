// Regression tests for the Gmail transaction parser.
// Every message below is synthetic (fake names / numbers) but follows the
// real templates that produced wrong records on the dashboard in Dec 2026.
import 'package:flutter_test/flutter_test.dart';
import 'package:lifemap/services/parsers/gmail_dtos.dart';
import 'package:lifemap/services/parsers/gmail_parser_logic.dart';

RawGmailMessage mail(String body,
    {String from = 'Axis Bank Alerts <alerts@axisbank.com>',
    String subject = 'Transaction alert',
    String id = 'm1'}) {
  return RawGmailMessage(
    id: id,
    threadId: 't-$id',
    internalDate: '1765811899000',
    plainTextBody: body,
    headers: [MessageHeaderDto('From', from), MessageHeaderDto('Subject', subject)],
  );
}

void main() {
  group('direction', () {
    test('"Amount Credited" UPI alert is a credit (was stored as -₹88,000)', () {
      final p = parseGmailMessage(mail(
          '15-12-2026 Dear Test User, Here\'s the summary of your transaction: '
          'Amount Credited: INR 88000.00 Account Number: XX1234 '
          'Date & Time: 15-12-26, 20:21:39 IST '
          'Transaction Info: UPI/P2A/111122223333/KARAN TRADERS/MAHB/ '
          'If this transaction is not initiated by you, please call 18001035577 '
          'to BLOCK UPI. Connect with us for any clarification.'));
      expect(p, isNotNull);
      expect(p!.direction, 'credit');
      expect(p.amount, 88000);
      expect(p.isP2P, isTrue);
      expect(p.guessedMerchant, 'KARAN TRADERS');
    });

    test('UPI debit to a person keeps the payee, not footer text', () {
      final p = parseGmailMessage(mail(
          'Dear Test User, Here\'s the summary of your transaction: '
          'Amount Debited: INR 100.00 Account Number: XX1234 '
          'Transaction Info: UPI/P2A/444455556666/RAVI KUMAR If this transaction '
          'is not initiated by you, please call 18001035577 to BLOCK UPI.'));
      expect(p!.direction, 'debit');
      expect(p.amount, 100);
      expect(p.guessedMerchant, 'RAVI KUMAR');
    });

    test('card spend with "Total Credit Limit" footer stays a debit', () {
      final p = parseGmailMessage(mail(
          '14-03-2026 Dear Test User, Here\'s the summary of your Axis Bank Credit '
          'Card Transaction: Transaction Amount: INR 394.85 Merchant Name: ZOMATO '
          'Axis Bank Credit Card No. XX4777 Date & Time: 14-03-2026, 12:28:07 IST '
          'Available Limit*: INR 10255.38 Total Credit Limit*: INR 186000 *The '
          'information above includes the available and total credit limit across '
          'all of your Axis Bank credit cards. If this transaction was not initiated '
          'by you: SMS BLOCK. Never share your Credit/Debit Card number/CVV. '
          'INR 394.85 spent on credit card no. XX4777'));
      expect(p!.direction, 'debit');
      expect(p.amount, 394.85);
      expect(p.guessedMerchant, 'ZOMATO');
    });

    test('processed e-mandate auto-pay is a real debit', () {
      final p = parseGmailMessage(mail(
          '02-11-2026 Dear Test User, Auto Pay for e-mandate of INR 1295.13 for '
          'PYU*EXAMPLE ADS has been processed on your Axis Bank Card no. XX6224 on '
          '02-11-2026. Click here to know more about managing your mandates.'));
      expect(p, isNotNull);
      expect(p!.direction, 'debit');
      expect(p.amount, 1295.13);
    });

    test('declined and upcoming debits are not transactions', () {
      expect(
          parseGmailMessage(mail(
              'Dear Test User, Your transaction of INR 7834 on your Axis Bank Credit '
              'Card no. XX 4777 has been declined, as domestic usage is disabled.')),
          isNull);
      expect(
          parseGmailMessage(mail(
              'Dear Test User, Here\'s a summary of the upcoming autopay transaction '
              'as per the e-mandate setup by you on your Axis Bank Card: '
              'Transaction Amount: INR 1295.13 Merchant Name: EXAMPLE ADS')),
          isNull);
    });

    test('earliest strong verb wins when both appear', () {
      expect(
          GmailPureParser.inferDirection(
              'Rs 500 has been debited from your account and credited to VPA abc@ybl'),
          'debit');
      expect(
          GmailPureParser.inferDirection(
              'Rs 500 has been credited to your account, debited from VPA abc@ybl'),
          'credit');
    });
  });

  group('amounts', () {
    test('card spend: amount, merchant and card digits', () {
      final p = parseGmailMessage(mail(
          '15-12-2026 Dear Test User, Here\'s the summary of your Axis Bank Credit '
          'Card Transaction: Transaction Amount: INR 135 Merchant Name: Chai Churi '
          'Axis Bank Credit Card No. XX4777 Date & Time: 15-12-2026, 19:02:14 IST '
          'Available Limit: INR 25000.00'));
      expect(p!.direction, 'debit');
      expect(p.amount, 135);
      expect(p.guessedMerchant, 'CHAI CHURI');
      expect(p.cardLast4, '4777');
      expect(p.instrument, 'Credit Card');
    });

    test('₹0 AutoPay notice is dropped (was a ₹35,998 "Max Limit" expense)', () {
      final p = parseGmailMessage(mail(
          '14-12-2026 Dear Customer, Here\'s the summary of your successful AutoPay '
          'transaction: Transaction Amount: INR 0.00 Merchant Name: Example AI '
          'AutoPay ID: AbCd1234 Axis Bank Card No. XX4777 Max Limit: INR 35998.51 '
          'To manage your AutoPay, visit the app.'));
      expect(p, isNull);
    });

    test('limits are never taken as the amount', () {
      expect(
          GmailPureParser.extractAnyInr('AutoPay set. Max Limit: INR 35998.51'),
          isNull);
    });

    test('foreign-currency card spend keeps currency and estimates INR', () {
      final p = parseGmailMessage(mail(
          '13-12-2026 Dear Test User, Here\'s the summary of your Axis Bank Credit '
          'Card Transaction: Transaction Amount: USD 17.7 Merchant Name: Upwork -972 '
          'Axis Bank Credit Card No. XX4777 Date & Time: 13-12-2026, 16:15:40 IST'));
      expect(p, isNotNull);
      expect(p!.fxCurrency, 'USD');
      expect(p.amountFx, 17.7);
      expect(p.fxRate, isNotNull);
      expect(p.amount, closeTo(17.7 * p.fxRate!, 0.01));
      expect(p.guessedMerchant, 'UPWORK');
    });

    test('gateway receipt "₹ 1,748 .00 Paid Successfully"', () {
      final p = parseGmailMessage(mail(
          'ZEPTO MARKETPLACE PRIVATE LIMITED ₹ 1,748 .00 Paid Successfully '
          'Payment Id pay_TEST123 Method upi test@ybl Paid On 12 Dec, 2026 05:33:28 PM IST',
          from: 'Razorpay <no-reply@razorpay.com>',
          subject: 'Payment successful'));
      expect(p!.direction, 'debit');
      expect(p.amount, 1748);
      expect(p.guessedMerchant, 'ZEPTO');
    });
  });

  group('non-transactions', () {
    test('credit card statement → bill reminder only (table layout parsed)', () {
      final p = parseGmailMessage(mail(
          'Axis Bank Dear Customer, Please find enclosed your credit card statement '
          'for DECEMBER 2026. Total Amount Due INR Minimum Amount Due (INR) '
          'Payment Due Date (DD-MM-YYYY) 46324.25 Dr 1191 Dr 01/01/2027 '
          'How do I access my statement? Option 1: open the app.',
          subject: 'Your credit card statement'));
      expect(p, isNotNull);
      expect(p!.billInfo, isNotNull);
      expect(p.billInfo!['totalDue'], 46324.25);
      expect(p.billInfo!['minDue'], 1191);
      expect(p.billInfo!['dueDate'], startsWith('2027-01-01'));
    });

    test('bank marketing mail is dropped (was a -₹300 expense)', () {
      final p = parseGmailMessage(mail(
          'Axis Bank To view your Money Quotient for November 2026 Click Here '
          'Hi TEST USER, Doesn\'t it feel great to have the best seats in the house? '
          'As a valued customer enjoy offers worth ₹300 on your Axis Bank Credit Card.',
          from: 'Axis Bank <news@axisbank.com>',
          subject: 'Your Money Quotient'));
      expect(p, isNull);
    });

    test('"refund initiated" is not money yet (was counted as spend)', () {
      final p = parseGmailMessage(mail(
          'EXAMPLE MARKETPLACE PRIVATE LIMITED ₹ 949.00 Refund has been initiated. '
          'Your bank may take upto 5-7 business days to credit the refund to your '
          'account. RRN for refund ID: rfnd_TEST',
          from: 'Razorpay <no-reply@razorpay.com>',
          subject: 'Refund initiated'));
      expect(p, isNull);
    });

    test('processed refund is a credit', () {
      final p = parseGmailMessage(mail(
          'Your refund of ₹949.00 has been processed and credited to your account '
          'ending 1234. Order ref 12345.',
          from: 'Shop <support@shop.example>',
          subject: 'Refund processed'));
      expect(p!.direction, 'credit');
      expect(p.amount, 949);
    });
  });

  group('merchant guessing', () {
    test('brand "VI" only matches the whole word', () {
      expect(
          GmailPureParser.guessMerchantSmart(
              'Your service request was provided. View details. Amount debited INR 500.'),
          isNot('VI'));
      expect(
          GmailPureParser.guessMerchantSmart('Vi recharge of ₹299 paid successfully'),
          'VI');
    });

    test('footer phrases are not merchants', () {
      expect(GmailPureParser.cleanMerchantName('CONNECT WITH US FOR ANY CLARIFICATION'),
          isNull);
      expect(GmailPureParser.cleanMerchantName('ACCESS YOUR STATEMENT OPTION 1'), isNull);
      expect(GmailPureParser.cleanMerchantName('BLOCK UPI'), isNull);
    });
  });

  group('cross-source dedupe', () {
    final t = DateTime(2026, 12, 12, 17, 33, 28);
    test('bank alert + gateway receipt for the same order are one payment', () {
      expect(
          GmailPureParser.likelySameTxn(
            amountA: 1748, timeA: t, last4A: '4777', merchantA: 'Zepto',
            amountB: 1748, timeB: t.add(const Duration(seconds: 40)),
            merchantB: 'ZEPTO MARKETPLACE PRIVATE LIMITED',
          ),
          isTrue);
    });
    test('same amount to different people is two payments', () {
      expect(
          GmailPureParser.likelySameTxn(
            amountA: 100, timeA: t, merchantA: 'RAVI KUMAR',
            amountB: 100, timeB: t.add(const Duration(minutes: 2)),
            merchantB: 'SITA DEVI',
          ),
          isFalse);
    });
    test('two alerts from the same bank are two payments', () {
      expect(
          GmailPureParser.likelySameTxn(
            amountA: 52, timeA: t, merchantA: 'CHAI CHURI',
            amountB: 52, timeB: t.add(const Duration(minutes: 3)),
            merchantB: 'CHAI CHURI', sameSenderDifferentMessage: true,
          ),
          isFalse);
    });
    test('far apart in time is two payments', () {
      expect(
          GmailPureParser.likelySameTxn(
            amountA: 500, timeA: t, amountB: 500,
            timeB: t.add(const Duration(minutes: 45)),
          ),
          isFalse);
    });
  });

  test('summary note replaces the raw email text', () {
    expect(
        GmailPureParser.summaryNote(
            merchant: 'ZEPTO', direction: 'debit', instrument: 'Credit Card',
            bank: 'AXIS', last4: '4777'),
        'Zepto · Axis Credit Card ••4777');
    expect(
        GmailPureParser.summaryNote(
            merchant: 'RAVI KUMAR', direction: 'debit', isP2P: true, instrument: 'UPI'),
        'To Ravi Kumar · UPI');
  });
}
