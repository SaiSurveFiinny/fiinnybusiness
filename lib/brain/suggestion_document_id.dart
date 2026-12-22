import 'dart:convert';

import 'package:crypto/crypto.dart';

/// Keep existing suggestion IDs so a repeat scan respects prior decisions.
/// Merchant text can contain path separators or even a full email body.
String suggestionDocumentId(String key) {
  final bytes = utf8.encode(key);
  if (key.isEmpty ||
      key == '.' ||
      key == '..' ||
      key.contains('/') ||
      (key.startsWith('__') && key.endsWith('__')) ||
      bytes.length > 1500) {
    return 'suggestion_${sha256.convert(bytes)}';
  }
  return key;
}
