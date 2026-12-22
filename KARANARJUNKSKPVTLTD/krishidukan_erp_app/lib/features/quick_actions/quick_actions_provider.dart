import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../app/app_actions.dart';
import '../auth/auth_repository.dart';

/// Shown until someone picks their own. Anything their role or plan doesn't
/// include is left out automatically.
const defaultQuickActions = [
  'pos',
  'b2b',
  'order_history',
  'khata',
  'all_bills',
  'unpaid_bills',
  'dues',
  'business',
];

/// The saved ids in order, or null for "never customised". Kept on the phone,
/// one list per login, so two people sharing a device don't mix theirs up.
class QuickActionsNotifier extends StateNotifier<List<String>?> {
  QuickActionsNotifier(this._uid) : super(null) {
    _load();
  }

  final String? _uid;
  bool _changed = false;

  String get _key => 'quick_actions_v1_$_uid';

  Future<void> _load() async {
    if (_uid == null) return;
    final saved = (await SharedPreferences.getInstance()).getStringList(_key);
    // An edit made while this was loading wins over what was saved before.
    if (mounted && !_changed && saved != null) state = saved;
  }

  Future<void> save(List<String> ids) async {
    _changed = true;
    state = List.unmodifiable(ids);
    if (_uid == null) return;
    await (await SharedPreferences.getInstance()).setStringList(_key, ids);
  }

  Future<void> reset() async {
    _changed = true;
    state = null;
    if (_uid == null) return;
    await (await SharedPreferences.getInstance()).remove(_key);
  }
}

final quickActionIdsProvider =
    StateNotifierProvider<QuickActionsNotifier, List<String>?>((ref) =>
        QuickActionsNotifier(
            ref.watch(authStateProvider.select((a) => a.valueOrNull?.uid))));

/// What to show: the chosen actions this person can still open.
final quickActionsProvider = Provider<List<AppAction>>((ref) {
  final ids = ref.watch(quickActionIdsProvider) ?? defaultQuickActions;
  final byId = {for (final a in ref.watch(appActionsProvider)) a.id: a};
  return [for (final id in ids) if (byId[id] != null) byId[id]!];
});
