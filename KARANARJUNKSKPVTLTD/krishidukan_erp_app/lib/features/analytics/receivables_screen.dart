import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/navigation.dart';
import '../../app/theme.dart';
import '../../core/access.dart';
import '../../core/erp_links.dart';
import '../../core/format.dart';
import '../../widgets/due_tile.dart';
import '../../widgets/range_selector.dart';
import '../../widgets/ui.dart';
import 'analytics_repository.dart';
import 'metrics.dart';

/// "Who owes me, and how do I get it back" — every due customer with Call and
/// Note on the row itself, plus one-tap reminders and payment links.
class ReceivablesScreen extends ConsumerStatefulWidget {
  const ReceivablesScreen({super.key});

  @override
  ConsumerState<ReceivablesScreen> createState() => _ReceivablesScreenState();
}

class _ReceivablesScreenState extends ConsumerState<ReceivablesScreen> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final m = ref.watch(metricsProvider);
    final canBills = ref.watch(accessProvider)?.bills == true;
    final billAmountsAvailable =
        ref.watch(billsProvider).hasValue && !m.paymentAmountsMissing;
    final position = ref.watch(positionProvider);

    return Column(
      children: [
        const PageHeader(title: 'Dues & collections'),
        Expanded(
          child: RefreshIndicator(
            color: AppColors.primary,
            backgroundColor: AppColors.surface,
            onRefresh: () async {
              ref.invalidate(billsProvider);
              ref.invalidate(positionProvider);
              await Future.wait([
                ref.read(billsProvider.future),
                ref.read(positionProvider.future),
              ]);
            },
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
              children: [
                position.when(
                  loading: () => const SkeletonBox(height: 150),
                  error: (_, __) => const EmptyNote(
                    'Couldn\'t load customer dues. Pull down to refresh.',
                    icon: Icons.wifi_off_rounded,
                  ),
                  data: (p) => _OwedCard(
                    total: p?.retailerOutstanding ?? 0,
                    customers: p?.customerDues.length ?? 0,
                  ),
                ),
                if (position.valueOrNull case final p?) ...[
                  const SizedBox(height: 8),
                  Text(
                      'Partner Worklist ${fmtInrExact(p.partnerDue)} · POS Khata ${fmtInrExact(p.posDue)}'),
                  if (p.unlinkedDue > 0)
                    Text('Unlinked B2B invoices ${fmtInrExact(p.unlinkedDue)}'),
                  if (p.partnerCredit > 0)
                    Text(
                        'Separate partner credit ${fmtInrExact(p.partnerCredit)}'),
                ],
                if ((position.valueOrNull?.unassignedDue ?? 0) > 0)
                  Text(
                      'Includes ${fmtInrExact(position.requireValue!.unassignedDue)} on POS bills without a unique customer match.'),
                const SectionHeader('Invoices this period'),
                const RangeSelector(),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: StatTile(
                        label: 'Applied',
                        value: billAmountsAvailable
                            ? fmtInrExact(m.collected)
                            : '—',
                        sub: '${m.paidCount} bills fully paid',
                        icon: Icons.south_west_rounded,
                        color: AppColors.good,
                        onTap: canBills
                            ? () => openBills(ref,
                                status: BillStatusFilter.received)
                            : null,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: StatTile(
                        label: 'Bill balances',
                        value: billAmountsAvailable
                            ? fmtInrExact(m.outstanding)
                            : '—',
                        sub: '${m.pendingCount + m.partialCount} bills open',
                        icon: Icons.schedule_rounded,
                        color: AppColors.critical,
                        onTap: canBills
                            ? () => openBills(ref,
                                status: BillStatusFilter.unpaid)
                            : null,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                if (m.paymentAmountsMissing)
                  const EmptyNote(
                      'Some partial online payments have no recorded amount.'),
                const Text(
                    'Bill balances only reflect payments linked to invoices. Account dues above also include partner credits and unallocated payments.'),
                const SizedBox(height: 10),
                _StatusBreakdown(
                  returned: m.billCount -
                      m.paidCount -
                      m.partialCount -
                      m.pendingCount,
                  paid: m.paidCount,
                  partial: m.partialCount,
                  pending: m.pendingCount,
                ),
                SectionHeader(
                  'Customer dues',
                  trailing: Text('All time', style: AppText.small),
                ),
                position.when(
                  loading: () => const SkeletonBox(height: 220),
                  error: (_, __) => const SizedBox.shrink(),
                  data: (p) {
                    final dues = p?.customerDues ?? const [];
                    if (dues.isEmpty) {
                      if ((p?.unassignedDue ?? 0) > 0 ||
                          (p?.unlinkedDue ?? 0) > 0) {
                        return const EmptyNote(
                            'No dues linked to a customer profile.');
                      }
                      return const EmptyNote('No pending dues — all settled.',
                          icon: Icons.verified_outlined);
                    }
                    final q = _query.trim().toLowerCase();
                    final shown = q.isEmpty
                        ? dues
                        : dues
                            .where((d) => d.name.toLowerCase().contains(q))
                            .toList();
                    final max = dues.first.amount;
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (dues.length > 6) ...[
                          TextField(
                            onChanged: (v) => setState(() => _query = v),
                            decoration: const InputDecoration(
                              hintText: 'Search customer',
                              prefixIcon: Icon(Icons.search_rounded, size: 21),
                              isDense: true,
                            ),
                          ),
                          const SizedBox(height: 10),
                        ],
                        if (shown.isEmpty)
                          EmptyNote('No customer matches "$_query".',
                              icon: Icons.person_search_outlined)
                        else
                          AppCard(
                            padding: const EdgeInsets.fromLTRB(14, 4, 10, 4),
                            child: Column(
                              children: [
                                for (var i = 0; i < shown.length; i++) ...[
                                  if (i > 0) const Divider(indent: 52),
                                  DueRow(
                                    due: shown[i],
                                    share: max == 0 ? 0 : shown[i].amount / max,
                                  ),
                                ],
                              ],
                            ),
                          ),
                      ],
                    );
                  },
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _OwedCard extends StatelessWidget {
  const _OwedCard({required this.total, required this.customers});

  final double total;
  final int customers;

  @override
  Widget build(BuildContext context) {
    return AppCard(
      padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              IconBadge(
                icon: Icons.account_balance_wallet_outlined,
                color: AppColors.critical,
                size: 34,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text('Customers owe you', style: AppText.label),
              ),
              Text(
                customers == 0
                    ? ''
                    : '$customers ${customers == 1 ? 'customer' : 'customers'}',
                style: AppText.label,
              ),
            ],
          ),
          const SizedBox(height: 12),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              fmtInrExact(total),
              style: AppText.figure.copyWith(fontSize: 30),
            ),
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () => openErp(context, '/payment-reminders'),
                  icon: Icon(Icons.notifications_active_outlined,
                      size: 18, color: AppColors.primary),
                  label: const Text('Remind'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton.icon(
                  onPressed: () => openErp(context, '/payment-links'),
                  icon: const Icon(Icons.link_rounded, size: 18),
                  label: const Text('Payment link'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// One stacked bar (paid / partly paid / pending) with a legend underneath.
class _StatusBreakdown extends StatelessWidget {
  const _StatusBreakdown({
    required this.paid,
    required this.partial,
    required this.pending,
    required this.returned,
  });

  final int paid;
  final int partial;
  final int pending;
  final int returned;

  @override
  Widget build(BuildContext context) {
    final total = paid + partial + pending + returned;
    final parts = [
      ('Paid', paid, AppColors.good),
      ('Partly paid', partial, AppColors.warning),
      ('Pending', pending, AppColors.critical),
      if (returned > 0) ('Returned', returned, AppColors.inkDim),
    ];

    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Bill status', style: AppText.label),
          const SizedBox(height: 10),
          ClipRRect(
            borderRadius: BorderRadius.circular(5),
            child: SizedBox(
              height: 10,
              child: total == 0
                  ? Container(color: AppColors.cardHi)
                  : Row(
                      children: [
                        for (final (_, n, c) in parts)
                          if (n > 0)
                            Expanded(flex: n, child: Container(color: c)),
                      ],
                    ),
            ),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 14,
            runSpacing: 6,
            children: [
              for (final (label, n, c) in parts)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                        width: 8,
                        height: 8,
                        decoration:
                            BoxDecoration(color: c, shape: BoxShape.circle)),
                    const SizedBox(width: 6),
                    Text('$label $n',
                        style: AppText.small.copyWith(color: AppColors.inkDim)),
                  ],
                ),
            ],
          ),
        ],
      ),
    );
  }
}
