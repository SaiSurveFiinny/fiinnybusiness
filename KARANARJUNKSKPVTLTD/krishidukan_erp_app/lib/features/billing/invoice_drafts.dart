part of 'billing_repository.dart';

class InvoiceDraft {
  InvoiceDraft(this.id, this.data);
  final String id;
  final Map<String, dynamic> data;
  String get number => str(data['draftNumber']);
  int get revision => dbl(data['revision']).toInt();
  String get retailerId => str(data['retailerId']);

  void check(Map<String, dynamic>? current) {
    if (current == null ||
        current['retailerId'] != retailerId ||
        dbl(current['revision']).toInt() != revision) {
      throw BillingException(
          'Draft changed, deleted or invoiced. Reopen the draft list.');
    }
  }
}

extension InvoiceDrafts on BillingRepository {
  CollectionReference<Map<String, dynamic>> _drafts(String id) =>
      _col('retailers').doc(id).collection('invoiceDrafts');

  Stream<List<InvoiceDraft>> drafts(String id) => _drafts(id)
      .orderBy('updatedAt', descending: true)
      .snapshots()
      .map((snapshot) =>
          [for (final doc in snapshot.docs) InvoiceDraft(doc.id, doc.data())]);

  Future<void> deleteDraft(InvoiceDraft draft) async {
    final ref = _drafts(draft.retailerId).doc(draft.id);
    await _db.runTransaction((tx) async {
      draft.check((await tx.get(ref)).data());
      tx.delete(ref);
    });
  }

  Future<InvoiceDraft> saveDraft(B2bHeader h, List<B2bLine> rows,
      double discount, InvoiceDraft? original) async {
    final active = rows.where((row) => row.isActive).toList();
    if (h.retailerId.isEmpty || active.isEmpty) {
      throw BillingException('Select a retailer and add an item.');
    }
    final source =
        original == null ? null : _drafts(original.retailerId).doc(original.id);
    final target = original?.retailerId == h.retailerId
        ? source!
        : _drafts(h.retailerId).doc();
    final counter = _col('counters').doc('b2bDraftCounter');
    final author = {'uid': _user.uid, 'name': _user.name};
    return _db.runTransaction((tx) async {
      if (!(await tx.get(_col('retailers').doc(h.retailerId))).exists) {
        throw BillingException('Select an existing retailer.');
      }
      final data = <String, dynamic>{};
      if (source != null) {
        final saved = (await tx.get(source)).data();
        original!.check(saved);
        data.addAll(saved!);
        if (source != target) tx.delete(source);
      } else {
        final seq =
            dbl((await tx.get(counter)).data()?['lastDraftNumber']).toInt() + 1;
        if (seq < 1) throw BillingException('Invalid draft counter.');
        tx.set(counter, {'lastDraftNumber': seq}, SetOptions(merge: true));
        data.addAll({
          'draftNumber': 'DRAFT-${seq.toString().padLeft(4, '0')}',
          'createdAt': FieldValue.serverTimestamp(),
          'createdBy': author
        });
      }
      data.addAll({
        'revision': (original?.revision ?? 0) + 1,
        'retailerId': h.retailerId,
        'retailerName': h.buyerName,
        'header': {
          'invoiceDate': isoDay(h.invoiceDate),
          'termsOfDelivery': h.termsOfDelivery,
          'modeOfPayment': h.modeOfPayment,
          'salesmanName': h.salesmanName,
          'salesmanId': h.salesmanId,
          'buyerName': h.buyerName,
          'buyerAddress': h.buyerAddress,
          'buyerGstin': h.buyerGstin,
          'buyerContact': h.buyerContact,
          'buyerState': h.buyerState,
          'retailerId': h.retailerId,
          'transporterId': h.transporterId,
          'transporterName': h.transporterName,
          'transporterContact': h.transporterContact,
        },
        'rows': [for (final row in active) row.toDraft()],
        'discountAmount': discount,
        'itemCount': active.length,
        'netAmount': b2bTotals(active, discount: discount).netAmount,
        'updatedAt': FieldValue.serverTimestamp(),
        'updatedBy': author,
      });
      tx.set(target, data);
      return InvoiceDraft(target.id, data);
    });
  }
}
