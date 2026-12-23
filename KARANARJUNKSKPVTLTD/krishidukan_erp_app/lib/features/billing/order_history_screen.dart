import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/theme.dart';
import '../../core/access.dart';
import '../../core/format.dart';
import '../../core/time_range.dart';
import '../../widgets/form_bits.dart';
import '../../widgets/ui.dart';
import '../../widgets/bill_tile.dart';
import '../analytics/analytics_repository.dart';
import '../analytics/models.dart';

enum OrderType { all, pos, b2b }

enum OrderPayment { all, paid, pending }

/// The filters of the web's OrderHistoryPage.tsx: shop and B2B bills only
/// (online orders have their own screen), type, payment, dates and a search
/// on bill number or customer. "Pending" includes partly paid, and a fully
/// returned bill counts as neither paid nor pending. [from]/[to] are business
/// days, both inclusive.
List<Bill> filterOrders(
  Iterable<Bill> bills, {
  OrderType type = OrderType.all,
  OrderPayment payment = OrderPayment.all,
  String query = '',
  DateTime? from,
  DateTime? to,
}) {
  final q = query.trim().toLowerCase();
  return [
    for (final b in bills)
      if (b.channel != Channel.online &&
          (type == OrderType.all ||
              (type == OrderType.b2b) == (b.channel == Channel.b2b)) &&
          switch (payment) {
            OrderPayment.all => true,
            OrderPayment.paid => b.paymentState == PaymentState.paid,
            OrderPayment.pending => b.paymentState == PaymentState.pending ||
                b.paymentState == PaymentState.partial,
          } &&
          (from == null || !b.date.isBefore(from)) &&
          (to == null || !b.date.isAfter(to)) &&
          (q.isEmpty ||
              b.number.toLowerCase().contains(q) ||
              b.customerName.toLowerCase().contains(q)))
        b,
  ];
}

/// Every POS bill and B2B invoice ever made, newest first. Tap one for its
/// details, then the invoice to share or print.
class OrderHistoryScreen extends ConsumerStatefulWidget {
  const OrderHistoryScreen({super.key});

  @override
  ConsumerState<OrderHistoryScreen> createState() => _OrderHistoryScreenState();
}

class _OrderHistoryScreenState extends ConsumerState<OrderHistoryScreen> {
  static const _types = {
    'All': OrderType.all,
    'POS': OrderType.pos,
    'B2B': OrderType.b2b,
  };
  static const _payments = {
    'Any payment': OrderPayment.all,
    'Paid': OrderPayment.paid,
    'Pending': OrderPayment.pending,
  };

  String _query = '';
  OrderType _type = OrderType.all;
  OrderPayment _payment = OrderPayment.all;
  DateTimeRange? _dates;

  Future<void> _pickDates() async {
    final today = erpDay(DateTime.now());
    final picked = await showDateRangePicker(
      context: context,
      firstDate: DateTime(2018),
      lastDate: DateTime(today.year, today.month, today.day),
      initialDateRange: _dates,
    );
    if (picked != null && mounted) setState(() => _dates = picked);
  }

  static DateTime? _day(DateTime? d) =>
      d == null ? null : DateTime.utc(d.year, d.month, d.day);

  static String _keyOf<T>(Map<String, T> options, T value) =>
      options.entries.firstWhere((e) => e.value == value).key;

  @override
  Widget build(BuildContext context) {
    final access = ref.watch(accessProvider);
    if (access?.bills != true) {
      return Scaffold(
        appBar: AppBar(title: const Text('Order history')),
        body: const Center(
            child: Text('Order history is not part of your access.')),
      );
    }
    final async = ref.watch(billsProvider);
    final orders = filterOrders(
      async.valueOrNull ?? const [],
      type: _type,
      payment: _payment,
      query: _query,
      from: _day(_dates?.start),
      to: _day(_dates?.end),
    );
    final net = orders.fold<double>(0, (s, b) => s + b.netSales);

    return Scaffold(
      appBar: AppBar(title: const Text('Order history')),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                TextField(
                  textInputAction: TextInputAction.search,
                  onChanged: (v) => setState(() => _query = v),
                  decoration: const InputDecoration(
                    hintText: 'Search bill number or customer',
                    prefixIcon: Icon(Icons.search_rounded, size: 21),
                    isDense: true,
                  ),
                ),
                const SizedBox(height: 10),
                ChoiceRow(
                  options: _types.keys.toList(),
                  selected: _keyOf(_types, _type),
                  onSelected: (s) => setState(() => _type = _types[s]!),
                ),
                const SizedBox(height: 8),
                ChoiceRow(
                  options: _payments.keys.toList(),
                  selected: _keyOf(_payments, _payment),
                  onSelected: (s) => setState(() => _payment = _payments[s]!),
                ),
                const SizedBox(height: 8),
                InputChip(
                  avatar: const Icon(Icons.date_range_rounded, size: 17),
                  label: Text(_dates == null
                      ? 'All dates'
                      : '${fmtFullDate(_dates!.start)} – ${fmtFullDate(_dates!.end)}'),
                  onPressed: _pickDates,
                  onDeleted: _dates == null
                      ? null
                      : () => setState(() => _dates = null),
                ),
                if (async.hasValue) ...[
                  const SizedBox(height: 6),
                  Text(
                    '${orders.length} ${orders.length == 1 ? 'bill' : 'bills'} · Net sales ${fmtInrExact(net)}',
                    style: AppText.label,
                  ),
                ],
              ],
            ),
          ),
          Expanded(child: _list(async, orders)),
        ],
      ),
    );
  }

  Widget _list(AsyncValue<List<Bill>> async, List<Bill> orders) {
    if (async.hasError && !async.hasValue) {
      return SingleChildScrollView(
        child: ErrorState(
          error: async.error!,
          onRetry: () => ref.invalidate(billsProvider),
        ),
      );
    }
    if (!async.hasValue) {
      return const Center(child: CircularProgressIndicator());
    }
    if (orders.isEmpty) {
      return const SingleChildScrollView(
        padding: EdgeInsets.all(16),
        child: EmptyNote('No bills match.', icon: Icons.receipt_long_outlined),
      );
    }
    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 28),
      itemCount: orders.length,
      separatorBuilder: (_, __) => const SizedBox(height: 8),
      itemBuilder: (_, i) => BillTile(
          key: ValueKey(orders[i].id), bill: orders[i], showYear: true),
    );
  }
}
