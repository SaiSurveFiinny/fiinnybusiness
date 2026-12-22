import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/theme.dart';
import '../../core/format.dart';
import '../../widgets/form_bits.dart';
import '../../widgets/ui.dart';
import 'field_sales_models.dart';
import 'field_sales_repository.dart';
import 'field_sales_screen.dart' show DayTile, VisitTile;

/// The owner's / analyst's view of their own field team — the app side of the
/// web's /sales-team. Only this tenant's reps and records are queried.
class SalesTeamScreen extends ConsumerStatefulWidget {
  const SalesTeamScreen({super.key});

  @override
  ConsumerState<SalesTeamScreen> createState() => _SalesTeamScreenState();
}

enum _Period { today, week, month30, month }

extension on _Period {
  String get label => switch (this) {
        _Period.today => 'Today',
        _Period.week => '7 days',
        _Period.month30 => '30 days',
        _Period.month => 'This month',
      };
  (String, String) get range {
    final today = istDateKey();
    return switch (this) {
      _Period.today => (today, today),
      _Period.week => (istDaysAgo(6), today),
      _Period.month30 => (istDaysAgo(29), today),
      _Period.month => (istMonthStart(), today),
    };
  }
}

class _SalesTeamScreenState extends ConsumerState<SalesTeamScreen> {
  _Period _period = _Period.week;
  String? _repId;

  void _fail() => showError(
      context, 'Could not save. Check your connection and try again.');

  @override
  Widget build(BuildContext context) {
    final (from, to) = _period.range;
    final key = (from, to, _repId);
    final reps = ref.watch(fsRepsProvider).valueOrNull ?? const <Rep>[];
    final sessions = ref.watch(fsSessionsProvider(key));
    final visits = ref.watch(fsVisitsProvider(key));
    final expenses = ref.watch(fsExpensesProvider(key));
    final attendance = ref.watch(fsAttendanceProvider(key));
    final leads = ref.watch(fsLeadsProvider(_repId));
    final repo = ref.watch(fieldSalesRepositoryProvider);

    final s = sessions.valueOrNull ?? const <DaySession>[];
    final v = visits.valueOrNull ?? const <SalesVisit>[];
    final e = expenses.valueOrNull ?? const <SalesExpense>[];
    final a = attendance.valueOrNull ?? const <SalesAttendance>[];
    final l = leads.valueOrNull ?? const <SalesLead>[];
    final error = sessions.error ??
        visits.error ??
        expenses.error ??
        attendance.error ??
        leads.error;
    final loading = sessions.isLoading || visits.isLoading;
    final pending = e.where((x) => x.status == 'pending').length;

    // Reps in view: the team (or the one picked) plus anyone with records in
    // range who has since left the sales role.
    final names = {for (final r in reps) r.uid: r.name};
    for (final x in s) {
      names.putIfAbsent(x.repId, () => x.repName);
    }
    for (final x in v) {
      names.putIfAbsent(x.repId, () => x.repName);
    }
    final shown = [
      for (final en in names.entries)
        if (_repId == null || en.key == _repId) Rep(en.key, en.value)
    ]..sort((x, y) => x.name.toLowerCase().compareTo(y.name.toLowerCase()));

    return DefaultTabController(
      length: 6,
      child: Scaffold(
        body: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              ChoiceRow(
                options: [for (final p in _Period.values) p.label],
                selected: _period.label,
                onSelected: (x) => setState(() =>
                    _period = _Period.values.firstWhere((p) => p.label == x)),
              ),
              const SizedBox(height: 8),
              DropdownButtonFormField<String?>(
                // Keyed so tapping a rep on Overview updates the picker too.
                key: ValueKey(_repId),
                initialValue: _repId,
                isDense: true,
                isExpanded: true,
                decoration: const InputDecoration(
                    labelText: 'Sales rep', isDense: true),
                items: [
                  const DropdownMenuItem<String?>(
                      value: null, child: Text('All reps')),
                  for (final r in reps)
                    DropdownMenuItem<String?>(
                        value: r.uid, child: Text(r.name)),
                ],
                onChanged: (x) => setState(() => _repId = x),
              ),
            ]),
          ),
          TabBar(
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            tabs: [
              const Tab(text: 'Overview'),
              const Tab(text: 'Day routes'),
              const Tab(text: 'Visits'),
              const Tab(text: 'Leads'),
              Tab(text: pending > 0 ? 'Expenses ($pending)' : 'Expenses'),
              const Tab(text: 'Attendance'),
            ],
          ),
          if (error != null)
            Padding(
              padding: const EdgeInsets.all(12),
              child: Text(
                  'Could not load sales data. You may not have access, or you are offline.',
                  style: AppText.body.copyWith(color: AppColors.critical)),
            ),
          if (!loading && reps.isEmpty && error == null)
            Padding(
              padding: const EdgeInsets.all(12),
              child: Text(
                  'No sales users yet. Add a user with the Sales role from Admin → Users on the web.',
                  style: AppText.label),
            ),
          Expanded(
            child: loading
                ? const Center(child: CircularProgressIndicator())
                : TabBarView(children: [
                    _list([
                      if (shown.isEmpty)
                        const EmptyNote('Nothing recorded for this period.'),
                      for (final r in shown)
                        _RepSummary(
                            rep: r,
                            sessions: s,
                            visits: v,
                            expenses: e,
                            leads: l,
                            onTap: () => setState(() => _repId = r.uid)),
                    ]),
                    _list([
                      if (s.isEmpty)
                        const EmptyNote('Nothing recorded for this period.'),
                      for (final x in s) DayTile(x, v, showRep: true),
                      if (s.isNotEmpty)
                        Text(
                            'Distance is a straight-line estimate along the recorded points; road distance is usually higher.',
                            style: AppText.label),
                    ]),
                    _list([
                      if (v.isEmpty)
                        const EmptyNote('Nothing recorded for this period.'),
                      for (final d in dateKeysBetween(from, to).reversed)
                        if (v.any((x) => x.dateKey == d)) ...[
                          Padding(
                            padding: const EdgeInsets.only(top: 6, bottom: 6),
                            child: Text(fmtDateKey(d), style: kMicro),
                          ),
                          for (final x in v.where((x) => x.dateKey == d))
                            VisitTile(x, showRep: true),
                        ],
                    ]),
                    _list([
                      if (l.isEmpty) const EmptyNote('No leads yet.'),
                      for (final x in l)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: AppCard(
                            child: Row(children: [
                              Expanded(
                                child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                          x.active
                                              ? x.name
                                              : '${x.name} (archived)',
                                          style: AppText.body.copyWith(
                                              fontWeight: FontWeight.w700)),
                                      Text(
                                          [
                                            leadStatuses[x.status] ?? x.status,
                                            x.area,
                                            x.phone
                                          ]
                                              .where((t) => t.isNotEmpty)
                                              .join(' · '),
                                          style: AppText.label),
                                    ]),
                              ),
                              PopupMenuButton<Rep>(
                                tooltip: 'Assign to rep',
                                onSelected: (to) => repo
                                    ?.reassignLead(x.id, to)
                                    .catchError((_) => _fail()),
                                itemBuilder: (_) => [
                                  for (final r in reps)
                                    CheckedPopupMenuItem(
                                        value: r,
                                        checked: r.uid == x.repId,
                                        child: Text(r.name)),
                                ],
                                child: Chip(
                                  avatar: const Icon(Icons.swap_horiz_rounded,
                                      size: 16),
                                  label: Text(names[x.repId] ?? x.repName),
                                ),
                              ),
                            ]),
                          ),
                        ),
                    ]),
                    _list([
                      if (e.isEmpty)
                        const EmptyNote('Nothing recorded for this period.'),
                      for (final x in e)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: AppCard(
                            child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(children: [
                                    Expanded(
                                      child: Text(
                                          '${fmtInr(x.amount)} · ${expenseCategories[x.category] ?? x.category}',
                                          style: AppText.body.copyWith(
                                              fontWeight: FontWeight.w700)),
                                    ),
                                    if (x.status != 'pending')
                                      StatusChip(
                                          x.status == 'approved'
                                              ? 'Approved'
                                              : 'Rejected',
                                          color: x.status == 'approved'
                                              ? AppColors.good
                                              : AppColors.critical),
                                  ]),
                                  Text(
                                      [
                                        x.repName,
                                        fmtDateKey(x.dateKey),
                                        if (x.note.isNotEmpty) x.note
                                      ].join(' · '),
                                      style: AppText.label),
                                  if (x.status == 'pending' &&
                                      repo != null) ...[
                                    const SizedBox(height: 8),
                                    Row(children: [
                                      FilledButton.icon(
                                        onPressed: () => repo
                                            .reviewExpense(x.id, true)
                                            .catchError((_) => _fail()),
                                        icon: const Icon(Icons.check_rounded,
                                            size: 18),
                                        label: const Text('Approve'),
                                      ),
                                      const SizedBox(width: 8),
                                      OutlinedButton.icon(
                                        onPressed: () async {
                                          final note =
                                              await _askReason(context);
                                          if (note == null) return;
                                          repo
                                              .reviewExpense(x.id, false, note)
                                              .catchError((_) => _fail());
                                        },
                                        icon: const Icon(Icons.close_rounded,
                                            size: 18),
                                        label: const Text('Reject'),
                                      ),
                                    ]),
                                  ],
                                ]),
                          ),
                        ),
                    ]),
                    _AttendanceList(
                        reps: shown,
                        rows: a,
                        from: from,
                        to: to,
                        onFail: _fail),
                  ]),
          ),
        ]),
      ),
    );
  }

  Widget _list(List<Widget> children) => ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 40), children: children);
}

Future<String?> _askReason(BuildContext context) {
  final ctl = TextEditingController();
  return showDialog<String>(
    context: context,
    builder: (c) => AlertDialog(
      title: const Text('Reject claim'),
      content: TextField(
          controller: ctl,
          decoration: const InputDecoration(labelText: 'Reason (optional)')),
      actions: [
        TextButton(
            onPressed: () => Navigator.pop(c), child: const Text('Cancel')),
        FilledButton(
            onPressed: () => Navigator.pop(c, ctl.text),
            child: const Text('Reject')),
      ],
    ),
  ).whenComplete(ctl.dispose);
}

class _RepSummary extends StatelessWidget {
  const _RepSummary({
    required this.rep,
    required this.sessions,
    required this.visits,
    required this.expenses,
    required this.leads,
    required this.onTap,
  });
  final Rep rep;
  final List<DaySession> sessions;
  final List<SalesVisit> visits;
  final List<SalesExpense> expenses;
  final List<SalesLead> leads;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final s = sessions.where((x) => x.repId == rep.uid).toList();
    final v = visits.where((x) => x.repId == rep.uid).toList();
    final e = expenses.where((x) => x.repId == rep.uid);
    final live = s.any((x) => x.isOpen && x.dateKey == istDateKey());
    final km =
        (s.fold<double>(0, (t, x) => t + (x.distanceKm ?? 0)) * 10).round() /
            10;
    final orders = v.fold<double>(0, (t, x) => t + (x.orderValue ?? 0));
    final collected = v.fold<double>(0, (t, x) => t + (x.collectedAmount ?? 0));
    final pending = e
        .where((x) => x.status == 'pending')
        .fold<double>(0, (t, x) => t + x.amount);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: AppCard(
        onTap: onTap,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            InitialAvatar(rep.name, size: 34),
            const SizedBox(width: 10),
            Expanded(child: Text(rep.name, style: AppText.section)),
            if (live) StatusChip('On field', color: AppColors.good),
          ]),
          const SizedBox(height: 10),
          Wrap(spacing: 18, runSpacing: 6, children: [
            _fact('Days', '${s.map((x) => x.dateKey).toSet().length}'),
            _fact('Visits', '${v.length}'),
            _fact('Km', '$km'),
            _fact('Orders', fmtInrCompact(orders)),
            _fact('Collected', fmtInrCompact(collected)),
            _fact('Leads',
                '${leads.where((x) => x.repId == rep.uid && x.active).length}'),
            if (pending > 0) _fact('Expenses pending', fmtInrCompact(pending)),
          ]),
        ]),
      ),
    );
  }

  Widget _fact(String label, String value) =>
      Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(value, style: AppText.body.copyWith(fontWeight: FontWeight.w700)),
        Text(label, style: AppText.label),
      ]);
}

class _AttendanceList extends ConsumerWidget {
  const _AttendanceList(
      {required this.reps,
      required this.rows,
      required this.from,
      required this.to,
      required this.onFail});
  final List<Rep> reps;
  final List<SalesAttendance> rows;
  final String from;
  final String to;
  final VoidCallback onFail;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final repo = ref.watch(fieldSalesRepositoryProvider);
    final byKey = {for (final r in rows) '${r.repId}_${r.dateKey}': r};
    final days = dateKeysBetween(from, to).reversed.take(31).toList();
    if (reps.isEmpty) {
      return const EmptyNote('Nothing recorded for this period.');
    }
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
      children: [
        for (final r in reps)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: AppCard(
              child: ExpansionTile(
                tilePadding: EdgeInsets.zero,
                shape: const Border(),
                title: Text(r.name, style: AppText.section),
                subtitle: Text(
                  attendanceStatuses.entries
                      .map((s) =>
                          '${s.value} ${rows.where((x) => x.repId == r.uid && x.status == s.key).length}')
                      .join(' · '),
                  style: AppText.label,
                ),
                children: [
                  for (final d in days)
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text(fmtDateKey(d)),
                      trailing: DropdownButton<String>(
                        value: byKey['${r.uid}_$d']?.status,
                        hint: const Text('–'),
                        underline: const SizedBox.shrink(),
                        items: [
                          for (final s in attendanceStatuses.entries)
                            DropdownMenuItem(value: s.key, child: Text(s.value))
                        ],
                        onChanged: repo == null
                            ? null
                            : (v) {
                                if (v != null) {
                                  repo
                                      .markAttendance(r.uid, r.name, d, v)
                                      .catchError((_) => onFail());
                                }
                              },
                      ),
                    ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}
