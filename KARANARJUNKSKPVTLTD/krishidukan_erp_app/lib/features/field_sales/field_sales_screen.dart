import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/theme.dart';
import '../../core/format.dart';
import '../../widgets/form_bits.dart';
import '../../widgets/ui.dart';
import '../auth/auth_repository.dart';
import '../customers/customer.dart';
import '../customers/customers_repository.dart';
import 'field_sales_models.dart';
import 'field_sales_repository.dart';

/// The sales rep's workspace — same features and data as the web's
/// /field-sales: start/end the day with GPS, log visits, leads, attendance,
/// expense claims and history. Every read is the rep's own records.
class FieldSalesScreen extends ConsumerStatefulWidget {
  const FieldSalesScreen({super.key});

  @override
  ConsumerState<FieldSalesScreen> createState() => _FieldSalesScreenState();
}

class _FieldSalesScreenState extends ConsumerState<FieldSalesScreen> {
  static const _trackEvery = Duration(minutes: 15);
  Timer? _tracker;
  String? _trackingSession;
  bool _busy = false;

  @override
  void dispose() {
    _tracker?.cancel();
    super.dispose();
  }

  /// Best-effort route points every 15 minutes while the day is open and the
  /// app is running. (Points while the phone is locked need a background
  /// location service — not part of this version.)
  void _syncTracker(DaySession? open) {
    if (open?.id == _trackingSession) return;
    _tracker?.cancel();
    _trackingSession = open?.id;
    if (open == null) return;
    _tracker = Timer.periodic(_trackEvery, (_) async {
      final repo = ref.read(fieldSalesRepositoryProvider);
      final fix = await currentFix();
      if (repo != null && fix != null) {
        repo.addTrackPoint(open.id, fix).catchError((_) {});
      }
    });
  }

  Future<void> _run(Future<void> Function() task) async {
    setState(() => _busy = true);
    try {
      await task();
    } catch (e) {
      if (mounted) {
        showError(
            context, 'Could not save. Check your connection and try again.');
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(appUserProvider).valueOrNull;
    final uid = user?.uid;
    final today = istDateKey();
    final range = (istDaysAgo(30), today, uid);
    final sessions = ref.watch(fsSessionsProvider(range));
    final visits = ref.watch(fsVisitsProvider(range));
    final leads = ref.watch(fsLeadsProvider(uid));

    // Latest first: a rep may start and end more than one session on the same date.
    // A just-started session has no server time yet, so it counts as newest.
    int startMs(DaySession s) => s.startedAt?.millisecondsSinceEpoch ?? 1 << 62;
    final todaySessions = (sessions.valueOrNull ?? const <DaySession>[])
        .where((s) => s.dateKey == today)
        .toList()
      ..sort((a, b) => startMs(b).compareTo(startMs(a)));
    final open = todaySessions.where((s) => s.isOpen).firstOrNull;
    final closed = todaySessions.where((s) => !s.isOpen).firstOrNull;
    final forgotten = (sessions.valueOrNull ?? const <DaySession>[])
        .where((s) => s.isOpen && s.dateKey.compareTo(today) < 0)
        .toList();
    final allVisits = visits.valueOrNull ?? const <SalesVisit>[];
    final todayVisits = allVisits.where((v) => v.dateKey == today).toList();
    _syncTracker(open);

    final repo = ref.watch(fieldSalesRepositoryProvider);
    final error = sessions.error ?? visits.error ?? leads.error;

    return DefaultTabController(
      length: 5,
      child: Scaffold(
        body: SafeArea(
          bottom: false,
          child: Column(children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
              child: Row(children: [
                Expanded(
                  child: Text('Field Sales', style: AppText.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                ),
                const SizedBox(width: 8),
                Text(fmtDateKey(today), style: AppText.label),
              ]),
            ),
            TabBar(
              isScrollable: true,
              tabAlignment: TabAlignment.start,
              tabs: const [
                Tab(text: 'Today'),
                Tab(text: 'Leads'),
                Tab(text: 'Attendance'),
                Tab(text: 'Expenses'),
                Tab(text: 'History'),
              ],
            ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(
                    'Could not load sales data. You may not have access, or you are offline.',
                    style: AppText.body.copyWith(color: AppColors.critical)),
              ),
            Expanded(
              child: TabBarView(children: [
                _TodayTab(
                  open: open,
                  closed: closed,
                  forgotten: forgotten,
                  onCloseForgotten: repo == null || !visits.hasValue
                      ? null
                      : (s) => _run(() async {
                            await repo.closeForgottenDay(s, allVisits);
                            if (context.mounted) {
                              showInfo(
                                  context, '${fmtDateKey(s.dateKey)} closed.');
                            }
                          }),
                  todayVisits: todayVisits,
                  activeLeads: (leads.valueOrNull ?? const [])
                      .where((l) => l.isOpen)
                      .length,
                  busy: _busy,
                  onStart: repo == null
                      ? null
                      : () => _run(() async {
                            final fix = await currentFix();
                            await repo.startDay(fix);
                            if (context.mounted) {
                              showInfo(
                                  context,
                                  fix != null
                                      ? 'Day started. Location recorded.'
                                      : 'Day started, but location was not available. Allow location for route tracking.');
                            }
                          }),
                  onEnd: repo == null || open == null
                      ? null
                      : () async {
                          final ok = await _confirm(
                              context, 'End your working day now?');
                          if (!ok) return;
                          await _run(() async {
                            final fix = await currentFix();
                            final km = await repo.endDay(open, allVisits, fix);
                            if (context.mounted) {
                              showInfo(context, 'Day ended · $km km travelled');
                            }
                          });
                        },
                  onLogVisit: () => _openVisitSheet(context, open),
                ),
                _LeadsTab(leads: leads.valueOrNull ?? const []),
                _AttendanceTab(uid: uid, name: user?.name ?? ''),
                _ExpensesTab(uid: uid),
                _HistoryTab(
                    sessions: sessions.valueOrNull ?? const [],
                    visits: allVisits),
              ]),
            ),
          ]),
        ),
      ),
    );
  }

  void _openVisitSheet(BuildContext context, DaySession? open) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _VisitSheet(session: open),
    );
  }
}

Future<bool> _confirm(BuildContext context, String message) async =>
    await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        content: Text(message),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(c, false),
              child: const Text('Cancel')),
          FilledButton(
              onPressed: () => Navigator.pop(c, true),
              child: const Text('Yes')),
        ],
      ),
    ) ==
    true;

double? _amount(String s) {
  final v = double.tryParse(s.replaceAll(',', '').trim());
  return v != null && v > 0 ? (v * 100).round() / 100 : null;
}

double _sum(Iterable<double?> xs) => xs.fold(0, (a, x) => a + (x ?? 0));

// ── Today ───────────────────────────────────────────────────────────────────
class _TodayTab extends StatelessWidget {
  const _TodayTab({
    required this.open,
    required this.closed,
    required this.forgotten,
    required this.onCloseForgotten,
    required this.todayVisits,
    required this.activeLeads,
    required this.busy,
    required this.onStart,
    required this.onEnd,
    required this.onLogVisit,
  });

  final DaySession? open;
  final DaySession? closed;
  final List<DaySession> forgotten;
  final void Function(DaySession)? onCloseForgotten;
  final List<SalesVisit> todayVisits;
  final int activeLeads;
  final bool busy;
  final VoidCallback? onStart;
  final VoidCallback? onEnd;
  final VoidCallback onLogVisit;

  @override
  Widget build(BuildContext context) {
    final status = open != null
        ? 'Day in progress since ${fmtIstTime(open!.startedAt)}'
        : closed != null
            ? 'Day closed · ${fmtIstTime(closed!.startedAt)} – ${fmtIstTime(closed!.endedAt)} · ${closed!.distanceKm ?? 0} km'
            : 'Day not started yet';
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
      children: [
        for (final s in forgotten) ...[
          AppCard(
            child: Row(children: [
              Expanded(
                child: Text('Your day on ${fmtDateKey(s.dateKey)} was not ended.',
                    style: AppText.body),
              ),
              TextButton(
                onPressed: busy || onCloseForgotten == null
                    ? null
                    : () => onCloseForgotten!(s),
                child: const Text('Close that day'),
              ),
            ]),
          ),
          const SizedBox(height: 12),
        ],
        AppCard(
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              if (open != null) ...[
                StatusChip('Live', color: AppColors.good),
                const SizedBox(width: 8),
              ],
              Expanded(child: Text(status, style: AppText.section)),
            ]),
            const SizedBox(height: 14),
            Row(children: [
              Expanded(
                child: open == null
                    ? BusyButton(
                        label: 'Start day',
                        icon: Icons.play_arrow_rounded,
                        busy: busy,
                        onPressed: onStart)
                    : FilledButton.icon(
                        onPressed: onLogVisit,
                        icon: const Icon(Icons.add_location_alt_rounded),
                        label: const Text('Log visit')),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: open == null
                    ? OutlinedButton.icon(
                        onPressed: onLogVisit,
                        icon: const Icon(Icons.add_location_alt_outlined),
                        label: const Text('Log visit'))
                    : OutlinedButton.icon(
                        onPressed: busy ? null : onEnd,
                        icon: const Icon(Icons.stop_rounded),
                        label: const Text('End day')),
              ),
            ]),
          ]),
        ),
        const SizedBox(height: 12),
        // Rows of Expanded (not a fixed-ratio grid) so the tiles grow with
        // large system font sizes instead of clipping.
        Row(children: [
          Expanded(child: _Kpi('Visits today', '${todayVisits.length}')),
          const SizedBox(width: 10),
          Expanded(
              child: _Kpi('Orders today',
                  fmtInrCompact(_sum(todayVisits.map((v) => v.orderValue))))),
        ]),
        const SizedBox(height: 10),
        Row(children: [
          Expanded(
              child: _Kpi(
                  'Collected today',
                  fmtInrCompact(
                      _sum(todayVisits.map((v) => v.collectedAmount))))),
          const SizedBox(width: 10),
          Expanded(child: _Kpi('Active leads', '$activeLeads')),
        ]),
        const SizedBox(height: 16),
        const SectionHeader("Today's visits"),
        const SizedBox(height: 8),
        if (todayVisits.isEmpty)
          const EmptyNote('No visits logged today.',
              icon: Icons.storefront_outlined)
        else
          for (final v in todayVisits) VisitTile(v),
      ],
    );
  }
}

class _Kpi extends StatelessWidget {
  const _Kpi(this.label, this.value);
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => AppCard(
        child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Text(value, style: AppText.title),
              const SizedBox(height: 2),
              Text(label, style: AppText.label),
            ]),
      );
}

/// One visit row — also used by the manager's Sales Team screen.
class VisitTile extends StatelessWidget {
  const VisitTile(this.v, {super.key, this.showRep = false});
  final SalesVisit v;
  final bool showRep;

  @override
  Widget build(BuildContext context) {
    final meta = [
      if (showRep) v.repName,
      visitPurposes[v.purpose] ?? v.purpose,
      if (v.leadStatus != null) leadStatuses[v.leadStatus] ?? v.leadStatus!,
      if ((v.orderValue ?? 0) > 0) 'Order ${fmtInr(v.orderValue!)}',
      if ((v.collectedAmount ?? 0) > 0)
        'Collected ${fmtInr(v.collectedAmount!)}',
      if (v.location == null) 'No GPS',
    ].join(' · ');
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: AppCard(
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(
              width: 48,
              child: Text(fmtIstTime(v.visitedAt), style: AppText.label)),
          Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Flexible(
                    child: Text(v.partyName,
                        style: AppText.body
                            .copyWith(fontWeight: FontWeight.w700))),
                const SizedBox(width: 6),
                StatusChip(v.isLead ? 'Lead' : 'Customer',
                    color: v.isLead ? AppColors.warning : AppColors.primary,
                    dot: false),
              ]),
              const SizedBox(height: 3),
              Text(meta, style: AppText.label),
              if (v.notes.isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(v.notes,
                    style: AppText.body.copyWith(color: AppColors.inkDim)),
              ],
              if (v.followUpDate != null) ...[
                const SizedBox(height: 4),
                Text('Follow up on ${fmtDateKey(v.followUpDate!)}',
                    style: AppText.label),
              ],
            ]),
          ),
        ]),
      ),
    );
  }
}

// ── Visit sheet ─────────────────────────────────────────────────────────────
class _VisitSheet extends ConsumerStatefulWidget {
  const _VisitSheet({required this.session});
  final DaySession? session;

  @override
  ConsumerState<_VisitSheet> createState() => _VisitSheetState();
}

class _VisitSheetState extends ConsumerState<_VisitSheet> {
  bool _lead = false;
  String? _partyId;
  String _q = '';
  String _purpose = 'follow_up';
  String _leadStatus = 'interested';
  final _order = TextEditingController();
  final _collected = TextEditingController();
  final _notes = TextEditingController();
  String? _followUp;
  bool _saving = false;

  @override
  void dispose() {
    _order.dispose();
    _collected.dispose();
    _notes.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final uid = ref.watch(appUserProvider).valueOrNull?.uid;
    final customers =
        ref.watch(customersProvider).valueOrNull ?? const <Customer>[];
    final leads =
        (ref.watch(fsLeadsProvider(uid)).valueOrNull ?? const <SalesLead>[])
            .where((l) => l.active);
    final options = _lead
        ? [for (final l in leads) (l.id, l.name, l.area)]
        : [for (final c in customers) (c.id, c.name, c.district)];
    final q = _q.trim().toLowerCase();
    final filtered = options
        .where((o) =>
            q.isEmpty ||
            o.$2.toLowerCase().contains(q) ||
            o.$3.toLowerCase().contains(q))
        .take(50)
        .toList();
    final selected = options.where((o) => o.$1 == _partyId).firstOrNull;

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        children: [
          Row(children: [
            Text('Log visit', style: AppText.title),
            const Spacer(),
            IconButton(
                onPressed: () => Navigator.pop(context),
                icon: const Icon(Icons.close_rounded),
                tooltip: 'Close'),
          ]),
          if (widget.session == null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(
                  'Your day is not started, so this visit will not be part of a day route.',
                  style: AppText.label),
            ),
          SegmentedButton<bool>(
            segments: const [
              ButtonSegment(
                  value: false,
                  label: Text('Customer'),
                  icon: Icon(Icons.store_rounded)),
              ButtonSegment(
                  value: true,
                  label: Text('Lead'),
                  icon: Icon(Icons.person_search_rounded)),
            ],
            selected: {_lead},
            onSelectionChanged: (s) => setState(() {
              _lead = s.first;
              _partyId = null;
              _q = '';
            }),
          ),
          const SizedBox(height: 10),
          TextField(
            decoration: const InputDecoration(
                hintText: 'Search name or area',
                prefixIcon: Icon(Icons.search),
                isDense: true),
            onChanged: (v) => setState(() => _q = v),
          ),
          const SizedBox(height: 8),
          Container(
            constraints: const BoxConstraints(maxHeight: 220),
            decoration: BoxDecoration(
              border: Border.all(color: AppColors.border),
              borderRadius: BorderRadius.circular(12),
            ),
            child: filtered.isEmpty
                ? Padding(
                    padding: const EdgeInsets.all(16),
                    child: Text(
                        _lead
                            ? 'No leads yet. Add one in the Leads tab.'
                            : 'No customers assigned to you. Ask your admin to assign retailers or districts.',
                        style: AppText.label),
                  )
                : ListView(shrinkWrap: true, children: [
                    for (final o in filtered)
                      ListTile(
                        dense: true,
                        selected: o.$1 == _partyId,
                        selectedTileColor: AppColors.primarySoft,
                        title: Text(o.$2),
                        subtitle: o.$3.isEmpty ? null : Text(o.$3),
                        trailing: o.$1 == _partyId
                            ? Icon(Icons.check_circle, color: AppColors.primary)
                            : null,
                        onTap: () => setState(() => _partyId = o.$1),
                      ),
                  ]),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            isExpanded: true,
            initialValue: _purpose,
            decoration: const InputDecoration(labelText: 'Purpose'),
            items: [
              for (final e in visitPurposes.entries)
                DropdownMenuItem(value: e.key, child: Text(e.value))
            ],
            onChanged: (v) => setState(() => _purpose = v ?? _purpose),
          ),
          if (_lead) ...[
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              isExpanded: true,
              initialValue: _leadStatus,
              decoration: const InputDecoration(labelText: 'Lead status'),
              items: [
                for (final e in leadStatuses.entries)
                  DropdownMenuItem(value: e.key, child: Text(e.value))
              ],
              onChanged: (v) => setState(() => _leadStatus = v ?? _leadStatus),
            ),
          ],
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
                child: AmountField(controller: _order, label: 'Order value')),
            const SizedBox(width: 10),
            Expanded(
                child: AmountField(controller: _collected, label: 'Collected')),
          ]),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.event_rounded),
            label: Text(_followUp == null
                ? 'Follow-up date (optional)'
                : 'Follow up on ${fmtDateKey(_followUp!)}'),
            onPressed: () async {
              final now = DateTime.now();
              final d = await showDatePicker(
                  context: context,
                  firstDate: now,
                  lastDate: now.add(const Duration(days: 365)),
                  initialDate: now);
              if (d != null) {
                setState(() => _followUp =
                    istDateKey(DateTime(d.year, d.month, d.day, 12)));
              }
            },
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _notes,
            maxLines: 3,
            maxLength: 1000,
            decoration: const InputDecoration(labelText: 'Notes'),
          ),
          const SizedBox(height: 8),
          BusyButton(
            label: 'Save visit',
            icon: Icons.add_location_alt_rounded,
            busy: _saving,
            onPressed:
                selected == null ? null : () => _save(selected.$1, selected.$2),
          ),
        ],
      ),
    );
  }

  Future<void> _save(String id, String name) async {
    final repo = ref.read(fieldSalesRepositoryProvider);
    if (repo == null) return;
    setState(() => _saving = true);
    try {
      final fix = await currentFix();
      await repo.logVisit(
        session: widget.session,
        isLead: _lead,
        partyId: id,
        partyName: name,
        purpose: _purpose,
        leadStatus: _lead ? _leadStatus : null,
        orderValue: _amount(_order.text),
        collectedAmount: _amount(_collected.text),
        notes: _notes.text,
        followUpDate: _followUp,
        fix: fix,
      );
      if (!mounted) return;
      Navigator.pop(context);
      showInfo(
          context,
          fix != null
              ? 'Visit saved with location.'
              : 'Visit saved without location.');
    } catch (_) {
      if (mounted) {
        showError(
            context, 'Could not save. Check your connection and try again.');
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }
}

// ── Leads ───────────────────────────────────────────────────────────────────
class _LeadsTab extends ConsumerWidget {
  const _LeadsTab({required this.leads});
  final List<SalesLead> leads;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final repo = ref.watch(fieldSalesRepositoryProvider);
    final active = leads.where((l) => l.active).toList();
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        heroTag: 'add-lead',
        onPressed: () => showModalBottomSheet<void>(
            context: context,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (_) => const _LeadSheet()),
        icon: const Icon(Icons.person_add_alt_1_rounded),
        label: const Text('Lead'),
      ),
      body: active.isEmpty
          ? const EmptyNote('No leads yet. Add shops you are pitching to.',
              icon: Icons.person_search_outlined)
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
              children: [
                for (final l in active)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: AppCard(
                      child: Row(children: [
                        Expanded(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(l.name,
                                    style: AppText.body
                                        .copyWith(fontWeight: FontWeight.w700)),
                                const SizedBox(height: 2),
                                Text(
                                    [l.contactPerson, l.phone, l.area]
                                        .where((s) => s.isNotEmpty)
                                        .join(' · '),
                                    style: AppText.label),
                                if (l.notes.isNotEmpty)
                                  Text(l.notes,
                                      style: AppText.body
                                          .copyWith(color: AppColors.inkDim)),
                              ]),
                        ),
                        PopupMenuButton<String>(
                          tooltip: 'Lead status',
                          onSelected: (v) {
                            if (repo == null) return;
                            final change = v == '__archive'
                                ? repo.updateLead(l.id, {'active': false})
                                : repo.updateLead(l.id, {'status': v});
                            change.catchError((_) {
                              if (context.mounted) {
                                showError(context,
                                    'Could not save. Check your connection and try again.');
                              }
                            });
                          },
                          itemBuilder: (_) => [
                            for (final e in leadStatuses.entries)
                              CheckedPopupMenuItem(
                                  value: e.key,
                                  checked: e.key == l.status,
                                  child: Text(e.value)),
                            const PopupMenuDivider(),
                            const PopupMenuItem(
                                value: '__archive',
                                child: Text('Archive lead')),
                          ],
                          child: StatusChip(leadStatuses[l.status] ?? l.status,
                              color: _leadColor(l.status)),
                        ),
                      ]),
                    ),
                  ),
              ],
            ),
    );
  }
}

Color _leadColor(String s) => switch (s) {
      'won' => AppColors.good,
      'lost' || 'not_interested' => AppColors.critical,
      'negotiating' || 'interested' => AppColors.warning,
      _ => AppColors.primary,
    };

class _LeadSheet extends ConsumerStatefulWidget {
  const _LeadSheet();

  @override
  ConsumerState<_LeadSheet> createState() => _LeadSheetState();
}

class _LeadSheetState extends ConsumerState<_LeadSheet> {
  final _name = TextEditingController();
  final _contact = TextEditingController();
  final _phone = TextEditingController();
  final _area = TextEditingController();
  final _notes = TextEditingController();
  String _status = 'new';
  bool _saving = false;

  @override
  void dispose() {
    for (final c in [_name, _contact, _phone, _area, _notes]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        children: [
          Row(children: [
            Text('Add lead', style: AppText.title),
            const Spacer(),
            IconButton(
                onPressed: () => Navigator.pop(context),
                icon: const Icon(Icons.close_rounded),
                tooltip: 'Close'),
          ]),
          TextField(
              controller: _name,
              maxLength: 120,
              decoration:
                  const InputDecoration(labelText: 'Shop / business name *'),
              onChanged: (_) => setState(() {})),
          TextField(
              controller: _contact,
              maxLength: 80,
              decoration: const InputDecoration(labelText: 'Contact person')),
          TextField(
              controller: _phone,
              maxLength: 15,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(labelText: 'Phone')),
          TextField(
              controller: _area,
              maxLength: 80,
              decoration: const InputDecoration(labelText: 'Area / village')),
          DropdownButtonFormField<String>(
            isExpanded: true,
            initialValue: _status,
            decoration: const InputDecoration(labelText: 'Status'),
            items: [
              for (final e in leadStatuses.entries)
                DropdownMenuItem(value: e.key, child: Text(e.value))
            ],
            onChanged: (v) => setState(() => _status = v ?? _status),
          ),
          const SizedBox(height: 12),
          TextField(
              controller: _notes,
              maxLines: 3,
              maxLength: 1000,
              decoration: const InputDecoration(labelText: 'Notes')),
          BusyButton(
            label: 'Save lead',
            icon: Icons.person_add_alt_1_rounded,
            busy: _saving,
            onPressed: _name.text.trim().isEmpty ? null : _save,
          ),
        ],
      ),
    );
  }

  Future<void> _save() async {
    final repo = ref.read(fieldSalesRepositoryProvider);
    if (repo == null) return;
    setState(() => _saving = true);
    try {
      final fix = await currentFix(timeout: const Duration(seconds: 6));
      await repo.createLead(
        name: _name.text,
        contactPerson: _contact.text,
        phone: _phone.text,
        area: _area.text,
        status: _status,
        notes: _notes.text,
        fix: fix,
      );
      if (!mounted) return;
      Navigator.pop(context);
      showInfo(context, 'Lead added.');
    } catch (_) {
      if (mounted) {
        showError(
            context, 'Could not save. Check your connection and try again.');
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }
}

// ── Attendance ──────────────────────────────────────────────────────────────
class _AttendanceTab extends ConsumerWidget {
  const _AttendanceTab({required this.uid, required this.name});
  final String? uid;
  final String name;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final from = istMonthStart();
    final to = istDateKey();
    final rows = ref.watch(fsAttendanceProvider((from, to, uid))).valueOrNull ??
        const <SalesAttendance>[];
    final byDay = {for (final r in rows) r.dateKey: r};
    final repo = ref.watch(fieldSalesRepositoryProvider);
    int count(String s) => rows.where((r) => r.status == s).length;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
      children: [
        Row(children: [
          Expanded(child: _Kpi('Present', '${count('present')}')),
          const SizedBox(width: 10),
          Expanded(child: _Kpi('Half day', '${count('half_day')}')),
          const SizedBox(width: 10),
          Expanded(child: _Kpi('Leave', '${count('leave')}')),
        ]),
        const SizedBox(height: 12),
        Text(
            'Starting your day marks you present. Use this to record leave or a half day.',
            style: AppText.label),
        const SizedBox(height: 8),
        for (final d in dateKeysBetween(from, to).reversed)
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(fmtDateKey(d)),
            trailing: DropdownButton<String>(
              value: byDay[d]?.status,
              hint: const Text('Not marked'),
              underline: const SizedBox.shrink(),
              items: [
                for (final e in attendanceStatuses.entries)
                  DropdownMenuItem(value: e.key, child: Text(e.value))
              ],
              onChanged: repo == null || uid == null
                  ? null
                  : (v) {
                      if (v == null) return;
                      repo.markAttendance(uid!, name, d, v).catchError((_) {
                        if (context.mounted) {
                          showError(context,
                              'Could not save. Check your connection and try again.');
                        }
                      });
                    },
            ),
          ),
      ],
    );
  }
}

// ── Expenses ────────────────────────────────────────────────────────────────
class _ExpensesTab extends ConsumerStatefulWidget {
  const _ExpensesTab({required this.uid});
  final String? uid;

  @override
  ConsumerState<_ExpensesTab> createState() => _ExpensesTabState();
}

class _ExpensesTabState extends ConsumerState<_ExpensesTab> {
  final _amountCtl = TextEditingController();
  final _note = TextEditingController();
  String _category = 'travel';
  String _day = istDateKey();
  bool _saving = false;

  @override
  void dispose() {
    _amountCtl.dispose();
    _note.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final rows = ref
            .watch(
                fsExpensesProvider((istDaysAgo(60), istDateKey(), widget.uid)))
            .valueOrNull ??
        const <SalesExpense>[];
    double total(String s) =>
        _sum(rows.where((r) => r.status == s).map((r) => r.amount));
    final repo = ref.watch(fieldSalesRepositoryProvider);
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
      children: [
        Row(children: [
          Expanded(child: _Kpi('Pending', fmtInrCompact(total('pending')))),
          const SizedBox(width: 10),
          Expanded(child: _Kpi('Approved', fmtInrCompact(total('approved')))),
        ]),
        const SizedBox(height: 12),
        AppCard(
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('New expense claim', style: AppText.section),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(
                child: DropdownButtonFormField<String>(
                  isExpanded: true,
                  initialValue: _category,
                  decoration: const InputDecoration(labelText: 'Category'),
                  items: [
                    for (final e in expenseCategories.entries)
                      DropdownMenuItem(value: e.key, child: Text(e.value))
                  ],
                  onChanged: (v) => setState(() => _category = v ?? _category),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                  child: AmountField(
                      controller: _amountCtl,
                      label: 'Amount',
                      onChanged: (_) => setState(() {}))),
            ]),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              icon: const Icon(Icons.event_rounded),
              label: Text('Date: ${fmtDateKey(_day)}'),
              onPressed: () async {
                final now = DateTime.now();
                final d = await showDatePicker(
                    context: context,
                    firstDate: now.subtract(const Duration(days: 60)),
                    lastDate: now,
                    initialDate: DateTime.parse('${_day}T12:00:00'));
                if (d != null) {
                  setState(() =>
                      _day = istDateKey(DateTime(d.year, d.month, d.day, 12)));
                }
              },
            ),
            const SizedBox(height: 10),
            TextField(
                controller: _note,
                maxLength: 300,
                decoration: const InputDecoration(labelText: 'Note')),
            BusyButton(
              label: 'Submit claim',
              icon: Icons.receipt_long_rounded,
              busy: _saving,
              onPressed: repo == null || _amount(_amountCtl.text) == null
                  ? null
                  : () async {
                      setState(() => _saving = true);
                      try {
                        await repo.fileExpense(_day, _category,
                            _amount(_amountCtl.text)!, _note.text);
                        _amountCtl.clear();
                        _note.clear();
                        if (context.mounted) {
                          showInfo(context, 'Expense claim submitted.');
                        }
                      } catch (_) {
                        if (context.mounted) {
                          showError(context,
                              'Could not save. Check your connection and try again.');
                        }
                      } finally {
                        if (mounted) setState(() => _saving = false);
                      }
                    },
            ),
          ]),
        ),
        const SizedBox(height: 12),
        if (rows.isEmpty)
          const EmptyNote('No expense claims yet.',
              icon: Icons.receipt_long_outlined),
        for (final x in rows)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: AppCard(
              child: Row(children: [
                Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                            '${fmtInr(x.amount)} · ${expenseCategories[x.category] ?? x.category}',
                            style: AppText.body
                                .copyWith(fontWeight: FontWeight.w700)),
                        Text(
                            [
                              fmtDateKey(x.dateKey),
                              if (x.note.isNotEmpty) x.note
                            ].join(' · '),
                            style: AppText.label),
                        if (x.reviewNote != null)
                          Text(x.reviewNote!, style: AppText.label),
                      ]),
                ),
                StatusChip(_expenseLabel(x.status),
                    color: _expenseColor(x.status)),
                if (x.status == 'pending')
                  IconButton(
                    tooltip: 'Delete',
                    icon: const Icon(Icons.delete_outline_rounded),
                    onPressed: () async {
                      if (repo == null ||
                          !await _confirm(
                              context, 'Delete this pending claim?')) {
                        return;
                      }
                      repo.deleteExpense(x.id).catchError((_) {
                        if (context.mounted) {
                          showError(context, 'Could not delete.');
                        }
                      });
                    },
                  ),
              ]),
            ),
          ),
      ],
    );
  }
}

String _expenseLabel(String s) => switch (s) {
      'approved' => 'Approved',
      'rejected' => 'Rejected',
      _ => 'Pending',
    };

Color _expenseColor(String s) => switch (s) {
      'approved' => AppColors.good,
      'rejected' => AppColors.critical,
      _ => AppColors.warning,
    };

// ── History ─────────────────────────────────────────────────────────────────
class _HistoryTab extends StatelessWidget {
  const _HistoryTab({required this.sessions, required this.visits});
  final List<DaySession> sessions;
  final List<SalesVisit> visits;

  @override
  Widget build(BuildContext context) {
    if (sessions.isEmpty) {
      return const EmptyNote('No working days yet.',
          icon: Icons.history_rounded);
    }
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 110),
      children: [
        for (final s in sessions) DayTile(s, visits),
      ],
    );
  }
}

/// One working day with a Maps route button — shared with Sales Team.
class DayTile extends StatelessWidget {
  const DayTile(this.s, this.visits, {super.key, this.showRep = false});
  final DaySession s;
  final List<SalesVisit> visits;
  final bool showRep;

  @override
  Widget build(BuildContext context) {
    final uri = mapsRouteUri(s.path(visits));
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: AppCard(
        child: Row(children: [
          Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(
                  showRep
                      ? '${fmtDateKey(s.dateKey)} · ${s.repName}'
                      : fmtDateKey(s.dateKey),
                  style: AppText.body.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 2),
              Text(
                [
                  '${fmtIstTime(s.startedAt)} – ${s.isOpen ? 'in progress' : fmtIstTime(s.endedAt)}',
                  '${s.visitCount} visits',
                  if (s.distanceKm != null) '${s.distanceKm} km',
                  if (s.startLocation == null) 'No GPS',
                ].join(' · '),
                style: AppText.label,
              ),
            ]),
          ),
          if (s.isOpen) StatusChip('Live', color: AppColors.good),
          if (uri != null)
            TextButton.icon(
              onPressed: () =>
                  launchUrl(uri, mode: LaunchMode.externalApplication),
              icon: const Icon(Icons.directions_rounded, size: 18),
              label: const Text('Route'),
            ),
        ]),
      ),
    );
  }
}
