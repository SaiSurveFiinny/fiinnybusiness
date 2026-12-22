import '../models/expense_item.dart';

bool _looksLikeSettlement(ExpenseItem e) {
  final type = e.type.toLowerCase();
  final label = (e.label ?? '').toLowerCase();
  if (type.contains('settle') || label.contains('settle')) {
    return true;
  }
  if (e.isBill == true && e.friendIds.length == 1) {
    return true;
  }
  return false;
}

Set<String> _participantsFor(ExpenseItem e) {
  final participants = <String>{};
  if (e.payerId.trim().isNotEmpty) {
    participants.add(e.payerId.trim());
  }
  participants.addAll(e.friendIds.where((id) => id.trim().isNotEmpty));
  if (e.customSplits != null) {
    participants
        .addAll(e.customSplits!.keys.where((id) => id.trim().isNotEmpty));
  }
  return participants;
}

/// Everyone on a shared expense: payer ∪ friendIds ∪ customSplits keys.
///
/// [ledgerOwner] repairs old "they paid" records: until Dec 2026 the add-split
/// dialog stored `friendIds: [payer]` when the FRIEND paid, so the only
/// participant was the payer and the expense vanished from both balances.
/// A record in someone's own ledger always involves that person, so when the
/// payer is the sole participant and is not the owner, the owner is added.
Set<String> expenseParticipants(ExpenseItem e, {String? ledgerOwner}) {
  final participants = _participantsFor(e);
  final owner = ledgerOwner?.trim() ?? '';
  final payer = e.payerId.trim();
  if (owner.isNotEmpty &&
      participants.length == 1 &&
      participants.contains(payer) &&
      payer != owner) {
    participants.add(owner);
  }
  return participants;
}

/// Who must receive a copy of [e] when [me] writes it: every participant
/// except me — INCLUDING the payer. Copying only to friendIds meant
/// "they paid" splits and "they paid me" settlements never reached the payer.
Set<String> copyTargets(ExpenseItem e, String me) {
  return expenseParticipants(e)
    ..removeWhere((p) => p.trim().isEmpty || p.trim() == me.trim());
}

/// True for settle-up records (not real spending).
bool isSettlementExpense(ExpenseItem e) => _looksLikeSettlement(e);

/// The part of [e] that is really [me]'s spending: settlements → 0; custom
/// split → my entry; shared → my equal share; personal → the full amount.
/// Used for dashboard totals so friends' shares and settlements don't
/// inflate "what I spent".
double myShareOf(ExpenseItem e, String me) {
  if (_looksLikeSettlement(e)) {
    return 0.0;
  }
  final splits = e.customSplits;
  if (splits != null && splits.isNotEmpty) {
    return splits[me] ?? 0.0;
  }
  final shared = e.friendIds.any((id) => id.trim().isNotEmpty) ||
      (e.groupId ?? '').trim().isNotEmpty;
  if (!shared) {
    return e.amount;
  }
  final participants = expenseParticipants(e, ledgerOwner: me);
  if (!participants.contains(me) || participants.isEmpty) {
    return 0.0;
  }
  return double.parse((e.amount / participants.length).toStringAsFixed(2));
}

Map<String, double> _equalSplit(double amount, Set<String> participants) {
  if (participants.isEmpty) {
    return const {};
  }
  final share = amount / participants.length;
  final rounded = double.parse(share.toStringAsFixed(2));
  return {for (final p in participants) p: rounded};
}

Map<String, double> _settlementSplit(ExpenseItem e, Set<String> participants) {
  if (participants.length != 2) {
    return _equalSplit(e.amount, participants);
  }
  final payer = e.payerId;
  final other =
      participants.firstWhere((id) => id != payer, orElse: () => payer);
  return {
    payer: 0.0,
    other: double.parse(e.amount.toStringAsFixed(2)),
  };
}

/// Effect of ONE expense on the balance between [you] (the ledger owner) and
/// [other]: +ve => other owes YOU, -ve => YOU owe other. The single balance
/// formula used by the Friends screen, friend detail and settle-up.
double pairDelta(ExpenseItem expense, String you, String other) {
  final participants = expenseParticipants(expense, ledgerOwner: you);
  if (!participants.contains(you) || !participants.contains(other)) {
    return 0.0;
  }

  Map<String, double> splits;
  if (expense.customSplits != null && expense.customSplits!.isNotEmpty) {
    splits = Map<String, double>.from(expense.customSplits!);
  } else if (_looksLikeSettlement(expense)) {
    splits = _settlementSplit(expense, participants);
  } else {
    splits = _equalSplit(expense.amount, participants);
  }

  if (expense.payerId == you) {
    return splits[other] ?? 0.0;
  } else if (expense.payerId == other) {
    return -(splits[you] ?? 0.0);
  }
  return 0.0; // a third person paid
}

/// +ve => other owes YOU. -ve => YOU owe other.
double netBetween(String you, String other, List<ExpenseItem> tx) {
  double net = 0.0;
  for (final expense in tx) {
    net += pairDelta(expense, you, other);
  }
  return double.parse(net.toStringAsFixed(2));
}

Map<String, double> pairwiseNetForUserInGroup(
  List<ExpenseItem> tx,
  String you,
  String groupId,
) {
  final scoped = tx.where((e) => (e.groupId ?? '').trim() == groupId).toList();
  final members = <String>{};
  for (final expense in scoped) {
    members.addAll(_participantsFor(expense));
  }
  members.removeWhere((id) => id.isEmpty || id == you);

  final result = <String, double>{};
  for (final member in members) {
    final net = netBetween(you, member, scoped);
    if (net.abs() >= 0.005) {
      result[member] = net;
    }
  }
  return result;
}

({double youOwe, double owedToYou, double net}) summarizeForHeader(
    Map<String, double> pairwise) {
  double youOwe = 0.0;
  double owedToYou = 0.0;
  for (final value in pairwise.values) {
    if (value > 0) {
      owedToYou += value;
    } else if (value < 0) {
      youOwe += -value;
    }
  }

  double round2(double v) => double.parse(v.toStringAsFixed(2));

  youOwe = round2(youOwe);
  owedToYou = round2(owedToYou);
  final net = round2(owedToYou - youOwe);

  if (net.abs() < 0.01 && youOwe.abs() < 0.01 && owedToYou.abs() < 0.01) {
    return (youOwe: 0.0, owedToYou: 0.0, net: 0.0);
  }

  return (youOwe: youOwe, owedToYou: owedToYou, net: net);
}
