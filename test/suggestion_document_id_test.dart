import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:lifemap/brain/suggestion_document_id.dart';

void main() {
  test('valid IDs still resolve to existing suggestions', () {
    for (final key in [
      'SINGLE|bank|1200',
      'bank|1234',
      'TEXT|BANK|1200',
      'stream|90',
    ]) {
      expect(suggestionDocumentId(key), key);
    }
  });

  test('email and SMS text cannot add Firestore path segments', () {
    for (final key in [
      'SINGLE|emi debited on 12/18|1200',
      'SINGLE|see https://example.org/loan/summary|1200',
      'bank/branch|1234',
      'TEXT|A/B|1200',
      'music/video|90',
    ]) {
      final id = suggestionDocumentId(key);
      expect('users/test/loan_suggestions/$id'.split('/'), hasLength(4));
      expect(id, suggestionDocumentId(key));
      expect(suggestionDocumentId(id), id);
      expect(id, isNot(suggestionDocumentId(key.replaceAll('/', '_'))));
    }
  });

  test('enforces the UTF-8 byte limit and preserves distinct long keys', () {
    final limit = '₹' * 500;
    expect(suggestionDocumentId(limit), limit);
    final id = suggestionDocumentId('${limit}a');
    expect(utf8.encode(id).length, lessThanOrEqualTo(1500));
    expect(id, isNot(suggestionDocumentId('${limit}b')));
  });

  test('reserved or empty IDs are replaced', () {
    for (final key in ['', '.', '..', '__reserved__']) {
      expect(
        suggestionDocumentId(key),
        matches(RegExp(r'^suggestion_[a-f0-9]{64}$')),
      );
    }
  });
}
