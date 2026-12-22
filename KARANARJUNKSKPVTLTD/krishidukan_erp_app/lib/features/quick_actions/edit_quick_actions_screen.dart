import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/app_actions.dart';
import '../../app/theme.dart';
import '../../widgets/ui.dart';
import 'quick_actions_provider.dart';

void openQuickActionsEditor(BuildContext context) =>
    Navigator.of(context).push(MaterialPageRoute<void>(
        builder: (_) => const EditQuickActionsScreen()));

/// Add, remove and reorder the shortcuts on Home and in the menu. Every change
/// is saved as it's made.
class EditQuickActionsScreen extends ConsumerWidget {
  const EditQuickActionsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final all = ref.watch(appActionsProvider);
    final chosen = ref.watch(quickActionsProvider);
    final customised = ref.watch(quickActionIdsProvider) != null;
    final chosenIds = {for (final a in chosen) a.id};
    final rest = [for (final a in all) if (!chosenIds.contains(a.id)) a];

    void save(List<AppAction> next) {
      // Keep saved shortcuts that are only hidden right now (a paused plan, a
      // permission switched off) so they return when access does.
      final available = {for (final a in all) a.id};
      final hidden = (ref.read(quickActionIdsProvider) ?? const <String>[])
          .where((id) => !available.contains(id));
      ref
          .read(quickActionIdsProvider.notifier)
          .save([for (final a in next) a.id, ...hidden]);
    }

    return Scaffold(
      appBar: AppBar(
        title: const Text('Edit quick actions'),
        actions: [
          if (customised)
            TextButton(
              onPressed: () =>
                  ref.read(quickActionIdsProvider.notifier).reset(),
              child: const Text('Reset'),
            ),
        ],
      ),
      body: CustomScrollView(
        slivers: [
          _heading('Your quick actions', 'Hold and drag to change the order.'),
          if (chosen.isEmpty)
            const SliverPadding(
              padding: EdgeInsets.symmetric(horizontal: 16),
              sliver: SliverToBoxAdapter(
                child: EmptyNote('Nothing here yet. Add some from below.',
                    icon: Icons.bolt_outlined),
              ),
            )
          else
            SliverReorderableList(
              itemCount: chosen.length,
              onReorderItem: (from, to) {
                final next = [...chosen];
                next.insert(to, next.removeAt(from));
                save(next);
              },
              itemBuilder: (_, i) => ReorderableDelayedDragStartListener(
                key: ValueKey(chosen[i].id),
                index: i,
                child: _ActionRow(
                  chosen[i],
                  leading: IconButton(
                    tooltip: 'Remove ${chosen[i].label}',
                    onPressed: () => save([...chosen]..removeAt(i)),
                    icon: Icon(Icons.remove_circle_outline_rounded,
                        color: AppColors.critical),
                  ),
                  trailing: ReorderableDragStartListener(
                    index: i,
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Icon(Icons.drag_handle_rounded,
                          color: AppColors.inkMute),
                    ),
                  ),
                ),
              ),
            ),
          if (rest.isNotEmpty)
            _heading('Add more', 'An arrow means it opens in the web ERP.'),
          SliverList.builder(
            itemCount: rest.length,
            itemBuilder: (_, i) => _ActionRow(
              rest[i],
              leading: IconButton(
                tooltip: 'Add ${rest[i].label}',
                onPressed: () => save([...chosen, rest[i]]),
                icon: Icon(Icons.add_circle_outline_rounded,
                    color: AppColors.good),
              ),
            ),
          ),
          const SliverPadding(padding: EdgeInsets.only(bottom: 32)),
        ],
      ),
    );
  }

  Widget _heading(String title, String hint) => SliverToBoxAdapter(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: AppText.section),
              const SizedBox(height: 2),
              Text(hint, style: AppText.small),
            ],
          ),
        ),
      );
}

class _ActionRow extends StatelessWidget {
  const _ActionRow(this.action, {required this.leading, this.trailing});

  final AppAction action;
  final Widget leading;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surface,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        child: Row(
          children: [
            leading,
            Icon(action.icon, size: 22, color: AppColors.inkDim),
            const SizedBox(width: 14),
            Expanded(child: Text(action.label, style: AppText.body)),
            if (action.external)
              Padding(
                padding: const EdgeInsets.only(right: 10),
                child: Icon(Icons.north_east_rounded,
                    size: 15, color: AppColors.inkMute),
              ),
            if (trailing != null) trailing!,
          ],
        ),
      ),
    );
  }
}
