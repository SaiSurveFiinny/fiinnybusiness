// Friends flows: the balance rules both people must agree on.
// Each case mirrors a flow from docs/fiinny-friends-personas.md.
import 'package:flutter_test/flutter_test.dart';
import 'package:lifemap/group/ledger_math.dart';
import 'package:lifemap/models/expense_item.dart';

const me = '+919000000001';
const friend = '+919000000002';
const third = '+919000000003';

ExpenseItem tx({
  required double amount,
  required String payer,
  List<String> friendIds = const [],
  Map<String, double>? splits,
  String type = 'General',
  String? label,
  bool isBill = false,
  String? groupId,
}) =>
    ExpenseItem(
      id: 'x',
      type: type,
      amount: amount,
      note: '',
      date: DateTime(2026, 12, 19),
      payerId: payer,
      friendIds: friendIds,
      customSplits: splits,
      label: label,
      isBill: isBill,
      groupId: groupId,
    );

void main() {
  group('split with a friend (persona: everyone)', () {
    test('I paid ₹100 equally → friend owes me ₹50, on both sides', () {
      final e = tx(amount: 100, payer: me, friendIds: [friend]);
      expect(netBetween(me, friend, [e]), 50);
      expect(netBetween(friend, me, [e]), -50); // friend's copy is identical
    });

    test('THEY paid ₹100 equally (new format) → I owe ₹50, on both sides', () {
      // friendIds = everyone except the payer
      final e = tx(amount: 100, payer: friend, friendIds: [me]);
      expect(netBetween(me, friend, [e]), -50);
      expect(netBetween(friend, me, [e]), 50);
    });

    test('old "they paid" record listing only the payer still counts for me', () {
      // Before Dec 2026 the dialog saved friendIds=[payer]; it vanished.
      final legacy = tx(amount: 100, payer: friend, friendIds: [friend]);
      expect(netBetween(me, friend, [legacy]), -50);
      expect(myShareOf(legacy, me), 50);
    });

    test('custom split 30/70 that I paid → friend owes me ₹70', () {
      final e = tx(amount: 100, payer: me, friendIds: [friend],
          splits: {me: 30, friend: 70});
      expect(netBetween(me, friend, [e]), 70);
      expect(myShareOf(e, me), 30);
    });
  });

  group('settle up (persona: everyone)', () {
    test('they paid me back ₹50 → balance 0 on BOTH sides', () {
      final split = tx(amount: 100, payer: me, friendIds: [friend]);
      final settle = tx(amount: 50, payer: friend, friendIds: [me],
          type: 'Settlement', label: 'Settlement', isBill: true);
      expect(netBetween(me, friend, [split, settle]), 0);
      expect(netBetween(friend, me, [split, settle]), 0);
    });

    test('partial settle ₹20 of ₹50 leaves ₹30', () {
      final split = tx(amount: 100, payer: me, friendIds: [friend]);
      final settle = tx(amount: 20, payer: friend, friendIds: [me],
          type: 'Settlement');
      expect(netBetween(me, friend, [split, settle]), 30);
    });
  });

  group('who receives a copy', () {
    test('the payer gets a copy when a friend paid (they-paid split / settle)', () {
      final e = tx(amount: 50, payer: friend, friendIds: [me]);
      expect(copyTargets(e, me), {friend});
    });
    test('everyone except me on a group expense', () {
      final e = tx(amount: 300, payer: me, friendIds: [friend, third], groupId: 'g');
      expect(copyTargets(e, me), {friend, third});
    });
    test('custom-split participants are included', () {
      final e = tx(amount: 90, payer: me, friendIds: [friend],
          splits: {me: 30, friend: 30, third: 30});
      expect(copyTargets(e, me), {friend, third});
    });
  });

  group('trip / flatmate groups', () {
    test('₹300 paid by me for 3 people → each owes ₹100', () {
      final e = tx(amount: 300, payer: me, friendIds: [friend, third], groupId: 'g');
      expect(pairwiseNetForUserInGroup([e], me, 'g'), {friend: 100.0, third: 100.0});
      expect(myShareOf(e, me), 100);
    });
  });

  group('dashboard counts only my share (the "expenses" complaint)', () {
    test('personal ₹100 → ₹100', () {
      expect(myShareOf(tx(amount: 100, payer: me), me), 100);
    });
    test('split ₹100 with a friend → ₹50, whoever paid', () {
      expect(myShareOf(tx(amount: 100, payer: me, friendIds: [friend]), me), 50);
      expect(myShareOf(tx(amount: 100, payer: friend, friendIds: [me]), me), 50);
    });
    test('settlements are not spending', () {
      expect(
          myShareOf(tx(amount: 500, payer: me, friendIds: [friend],
              type: 'Settlement'), me),
          0);
    });
  });
}
