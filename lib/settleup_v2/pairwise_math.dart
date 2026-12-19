import '../models/expense_item.dart';
import '../group/ledger_math.dart' show pairDelta;

class PairwiseTotals {
  final double owe;
  final double owed;
  final double net;

  const PairwiseTotals({
    required this.owe,
    required this.owed,
    required this.net,
  });
}

class PairwiseBucketTotals {
  final double owe;
  final double owed;

  const PairwiseBucketTotals({
    required this.owe,
    required this.owed,
  });

  double get net => owed - owe;
}

class PairwiseBreakdown {
  final PairwiseTotals totals;
  final Map<String, PairwiseBucketTotals> buckets;

  const PairwiseBreakdown({
    required this.totals,
    required this.buckets,
  });
}

bool isSettlementLike(ExpenseItem e) {
  final type = (e.type).toLowerCase();
  final label = (e.label ?? '').toLowerCase();
  if (type.contains('settle') || label.contains('settle')) {
    return true;
  }
  if ((e.friendIds.length == 1) &&
      (e.customSplits == null || e.customSplits!.isEmpty)) {
    return e.isBill == true;
  }
  return false;
}

/// True when [e] moves money between [you] and [friend]. Uses the app's one
/// balance formula (ledger_math.pairDelta), which also counts old "they paid"
/// records that listed only the payer — they were missing from history.
bool involvesPair(ExpenseItem e, String you, String friend) =>
    pairDelta(e, you, friend) != 0.0;

List<ExpenseItem> pairwiseExpenses(
  String you,
  String friend,
  Iterable<ExpenseItem> all,
) {
  final list = all.where((e) => involvesPair(e, you, friend)).toList();
  list.sort((a, b) => b.date.compareTo(a.date));
  return list;
}

PairwiseBreakdown computePairwiseBreakdown(
  String you,
  String friend,
  Iterable<ExpenseItem> pairwise,
) {
  double youOwe = 0.0;
  double owedToYou = 0.0;
  final oweByBucket = <String, double>{};
  final owedByBucket = <String, double>{};

  String bucketId(String? groupId) =>
      (groupId == null || groupId.isEmpty) ? '__none__' : groupId;

  for (final e in pairwise) {
    final bucket = bucketId(e.groupId);
    final d = pairDelta(e, you, friend); // +ve: friend owes you
    if (d > 0) {
      owedToYou += d;
      owedByBucket[bucket] = (owedByBucket[bucket] ?? 0) + d;
    } else if (d < 0) {
      youOwe += -d;
      oweByBucket[bucket] = (oweByBucket[bucket] ?? 0) - d;
    }
  }

  double round2(double value) => double.parse(value.toStringAsFixed(2));
  bool isSettled(double owed, double owe) => (owed - owe).abs() < 0.01;

  youOwe = round2(youOwe);
  owedToYou = round2(owedToYou);
  double net = round2(owedToYou - youOwe);

  if (isSettled(owedToYou, youOwe)) {
    youOwe = 0.0;
    owedToYou = 0.0;
    net = 0.0;
  }

  final buckets = <String, PairwiseBucketTotals>{};
  final bucketKeys = {...oweByBucket.keys, ...owedByBucket.keys};
  for (final key in bucketKeys) {
    final owe = round2(oweByBucket[key] ?? 0.0);
    final owed = round2(owedByBucket[key] ?? 0.0);
    if (isSettled(owed, owe)) {
      buckets[key] = const PairwiseBucketTotals(owe: 0.0, owed: 0.0);
    } else {
      buckets[key] = PairwiseBucketTotals(owe: owe, owed: owed);
    }
  }

  return PairwiseBreakdown(
    totals: PairwiseTotals(owe: youOwe, owed: owedToYou, net: net),
    buckets: buckets,
  );
}
