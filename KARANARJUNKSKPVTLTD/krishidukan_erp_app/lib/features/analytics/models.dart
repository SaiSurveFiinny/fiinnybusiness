import 'package:cloud_firestore/cloud_firestore.dart';

import '../../core/parse.dart';
import '../../core/time_range.dart';

enum Channel { b2b, b2c, online }

extension ChannelX on Channel {
  String get label => switch (this) {
        Channel.b2b => 'B2B',
        Channel.b2c => 'POS',
        Channel.online => 'Online',
      };
}

enum PaymentState { paid, partial, pending, returned }

extension PaymentStateX on PaymentState {
  String get label => switch (this) {
        PaymentState.paid => 'Paid',
        PaymentState.returned => 'Returned',
        PaymentState.partial => 'Partial',
        PaymentState.pending => 'Pending',
      };
}

class Bill {
  const Bill({
    required this.id,
    required this.number,
    required this.customerName,
    required this.channel,
    required this.amount,
    required this.amountPaid,
    required this.paymentState,
    required this.date,
    required this.paymentMode,
    this.returnedAmount = 0,
    this.paymentAmountMissing = false,
    this.retailerId,
    this.phone = '',
    this.createdAt,
  });

  final String id;
  final String number;
  final String customerName;
  final Channel channel;
  final double amount;
  final double amountPaid;
  final double returnedAmount;
  final bool paymentAmountMissing;
  final PaymentState paymentState;
  final DateTime date;
  final String paymentMode;

  /// Present only when the bill is linked to a retailer record — that's what
  /// lets a note be written to the same retailers/{id}/notes the web ERP's
  /// Customer Profile "Notes" tab reads, so it stays in sync both ways.
  final String? retailerId;
  final String phone;

  /// When it was entered. [date] is only a day, so this orders one day's bills.
  final DateTime? createdAt;

  /// Newest bill date first, then the latest entered.
  static int newestFirst(Bill a, Bill b) {
    final byDay = b.date.compareTo(a.date);
    if (byDay != 0) return byDay;
    final epoch = DateTime.fromMillisecondsSinceEpoch(0);
    return (b.createdAt ?? epoch).compareTo(a.createdAt ?? epoch);
  }

  // Keep the invoice and the original payment intact for receipts.
  double get netSales =>
      _outstanding(amount, returnedAmount.clamp(0, double.infinity).toDouble());
  double get appliedPaid =>
      ((amountPaid * 100).round() / 100).clamp(0, netSales).toDouble();
  double get outstanding => _outstanding(netSales, appliedPaid);
  String get statusLabel =>
      returnedAmount > 0 && netSales == 0 ? 'Returned' : paymentState.label;
  bool get canCall => phone.trim().isNotEmpty;
  bool get canNote => (retailerId ?? '').isNotEmpty;

  static Bill fromSalesOrder(String id, Map<String, dynamic> d) {
    final isB2B = isB2bOrder(d);
    final amount = _num(
        d['grandTotal'] ?? d['netAmount'] ?? d['totalAmount'] ?? d['amount']);
    final paid = _amountPaid(d, amount);
    final returned = _returnedAmount(d, amount);
    // str() rather than `as String`: imports stored phone numbers (and the
    // odd order number) as numbers, and one such doc used to throw here and
    // blank the whole bill list.
    final name = str(d['retailerName'] ?? d['buyerName']).trim();
    final retailerId = str(d['retailerId']).trim();
    return Bill(
      id: id,
      number: str(d['orderNumber']).isEmpty ? id : str(d['orderNumber']),
      customerName: name.isNotEmpty ? name : 'Walk-in Customer',
      channel: isB2B ? Channel.b2b : Channel.b2c,
      amount: amount,
      amountPaid: paid,
      returnedAmount: returned,
      paymentState: _paymentState(amount, returned, paid),
      date: salesBusinessDay(d) ?? DateTime.utc(1),
      paymentMode: str(d['paymentMethod'] ?? d['modeOfPayment']),
      retailerId: retailerId.isNotEmpty ? retailerId : null,
      // POS bills carry phoneNumber; B2B invoices carry buyerContact.
      phone: str(d['phoneNumber'] ?? d['buyerContact']).trim(),
      createdAt: tsToDate(d['createdAt']),
    );
  }

  static Bill fromOnlineOrder(String id, Map<String, dynamic> d) {
    final amount = _num(d['amount'] ?? d['grandTotal'] ?? d['finalTotal']);
    final paid = _amountPaid(d, amount);
    final returned = _returnedAmount(d, amount);
    final paymentAmountMissing = _outstanding(amount, returned) > 0 &&
        str(d['paymentStatus']).trim().toLowerCase() == 'partial' &&
        paid == 0;
    final name = str(d['customerName'] ?? d['retailerName']).trim();
    final retailerId = str(d['retailerId']).trim();
    return Bill(
      id: id,
      number: str(d['orderNumber']).isEmpty ? id : str(d['orderNumber']),
      customerName: name.isNotEmpty ? name : 'Online Customer',
      channel: Channel.online,
      amount: amount,
      amountPaid: paid,
      returnedAmount: returned,
      paymentState: paymentAmountMissing
          ? PaymentState.partial
          : _paymentState(amount, returned, paid),
      paymentAmountMissing: paymentAmountMissing,
      date: recordBusinessDay(d['createdAt']) ?? DateTime.utc(1),
      paymentMode: str(d['paymentMethod']),
      retailerId: retailerId.isNotEmpty ? retailerId : null,
      phone: str(d['phoneNumber'] ?? d['customerPhone']).trim(),
      createdAt: tsToDate(d['createdAt']),
    );
  }
}

final _legacyB2bNumber = RegExp(
  r'^(SO-|B2B[-/]|[A-Z][A-Z0-9]*/\d{2}-\d{2}/\d+$)',
  caseSensitive: false,
);
final _dateOnly = RegExp(r'^\d{4}-\d{2}-\d{2}$');

bool isB2bOrder(Map<String, dynamic> order) =>
    order['invoiceType'] == 'B2B_GST' ||
    _legacyB2bNumber.hasMatch(str(order['orderNumber']).trim());

bool isLiveBill(Map<String, dynamic> order) =>
    order['deleted'] != true &&
    !const {
      'cancelled',
      'canceled',
      'draft',
      'void',
      'voided',
      'rejected',
      'deleted'
    }.contains(str(order['status']).trim().toLowerCase());

double _returnedAmount(Map<String, dynamic> order, double amount) {
  if (const {'returned', 'refunded', 'fully_returned', 'fully_refunded'}
      .contains(str(order['status']).trim().toLowerCase())) {
    return amount;
  }
  return _num(order['returnTotal']).clamp(0, double.infinity).toDouble();
}

DateTime? salesBusinessDay(Map<String, dynamic> order) =>
    recordBusinessDay(order['invoiceDate']) ??
    recordBusinessDay(order['createdAt']);

DateTime? recordBusinessDay(dynamic raw) {
  final value = raw is String &&
          RegExp(r'^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$')
              .hasMatch(raw)
      ? '$raw+05:30'
      : raw;
  final parsed = tsToDate(value);
  if (parsed == null) return null;
  if (raw is String && _dateOnly.hasMatch(raw)) {
    final day = DateTime.utc(parsed.year, parsed.month, parsed.day);
    return day.toIso8601String().startsWith('${raw}T') ? day : null;
  }
  return erpDay(parsed);
}

DateTime? tsToDate(dynamic v) {
  if (v is Timestamp) return v.toDate();
  if (v is DateTime) return v;
  if (v is String && v.isNotEmpty) return DateTime.tryParse(v);
  if (v is int) return DateTime.fromMillisecondsSinceEpoch(v);
  return null;
}

double _amountPaid(Map<String, dynamic> order, double amount) {
  final amountPaid = order['amountPaid'];
  final explicit =
      amountPaid != null && amountPaid != '' ? amountPaid : order['paidAmount'];
  if (explicit != null && explicit != '') {
    return _num(explicit).clamp(0, amount > 0 ? amount : 0);
  }
  final status = str(order['paymentStatus']);
  final paymentStatus = status.isEmpty ? str(order['status']) : status;
  if (paymentStatus.trim().toLowerCase() == 'paid') {
    return amount > 0 ? amount : 0;
  }
  final credit = _num(order['creditAmount']);
  return credit > 0 && amount > credit ? amount - credit : 0;
}

double _outstanding(double net, double paid) =>
    ((net * 100).round() - (paid * 100).round()).clamp(0, double.infinity) /
    100;

PaymentState _paymentState(double gross, double returned, double paid) {
  final amount = _outstanding(gross, returned);
  if (amount == 0 && gross > 0) return PaymentState.returned;
  if (_outstanding(amount, paid) == 0) return PaymentState.paid;
  return paid > 0.005 ? PaymentState.partial : PaymentState.pending;
}

double _num(dynamic value) {
  final number = value is num ? value.toDouble() : double.tryParse(str(value));
  return number != null && number.isFinite ? number : 0;
}

double asDouble(dynamic v) => _num(v);

class DailyPoint {
  const DailyPoint(this.date, this.b2b, this.b2c, this.online);
  final DateTime date;
  final double b2b;
  final double b2c;
  final double online;
  double get total => b2b + b2c + online;
}

class NamedAmount {
  const NamedAmount(this.name, this.amount, {this.retailerId, this.phone = ''});
  final String name;
  final double amount;

  /// Present for a customer due (backed by a real retailer doc); absent for a
  /// top-supplier row, which has no call/note target.
  final String? retailerId;
  final String phone;

  bool get canCall => phone.trim().isNotEmpty;
  bool get canNote => (retailerId ?? '').isNotEmpty;
}

/// All-time balance-sheet snapshot — not affected by the time filter.
/// One dated flow record (a purchase or a supplier payment), kept so the UI
/// can re-sum them for whatever time window is selected — mirrors the web's
/// posInRange/pmtsInRange filtering in AnalyticsPage.tsx.
class DatedAmount {
  const DatedAmount(this.date, this.amount);
  final DateTime date;
  final double amount;
}

class PositionSnapshot {
  const PositionSnapshot({
    required this.supplierOutstanding,
    required this.retailerOutstanding,
    this.unassignedDue = 0,
    this.partnerDue = 0,
    this.posDue = 0,
    this.unlinkedDue = 0,
    this.partnerCredit = 0,
    required this.inventoryValue,
    required this.purchaseFlow,
    required this.paymentFlow,
    required this.customerDues,
  });

  final double supplierOutstanding;
  final double retailerOutstanding;
  final double unassignedDue;
  final double partnerDue;
  final double posDue;
  final double unlinkedDue;
  final double partnerCredit;
  final double inventoryValue;
  final List<DatedAmount> purchaseFlow;
  final List<DatedAmount> paymentFlow;

  /// Every customer with money still owed, largest first.
  final List<NamedAmount> customerDues;

  double get netPosition =>
      retailerOutstanding + inventoryValue - supplierOutstanding;

  List<NamedAmount> get topRetailerDues => customerDues.take(5).toList();

  double get purchasesAllTime => purchaseFlow.fold(0, (s, d) => s + d.amount);
  double get paymentsAllTime => paymentFlow.fold(0, (s, d) => s + d.amount);
}
