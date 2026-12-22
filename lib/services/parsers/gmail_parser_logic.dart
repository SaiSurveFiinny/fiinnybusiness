import 'dart:math' as math;
import 'gmail_dtos.dart';
import '../ingest_filters.dart' as filt;

enum BankTier { major, other, unknown }

class DetectedBank {
  final String? code;
  final String? display;
  final BankTier tier;
  const DetectedBank({this.code, this.display, this.tier = BankTier.unknown});
}

class BankProfile {
  final String code;
  final String display;
  final List<String> domains;
  final List<String> headerHints;
  const BankProfile({
    required this.code,
    required this.display,
    this.domains = const [],
    this.headerHints = const [],
  });
}

class GmailPureParser {
  static const List<BankProfile> majorBanks = [
    // Public sector
    BankProfile(
      code: 'SBI',
      display: 'State Bank of India',
      domains: ['sbi.co.in'],
      headerHints: ['state bank of india', 'sbi'],
    ),
    BankProfile(
      code: 'PNB',
      display: 'Punjab National Bank',
      domains: ['pnb.co.in'],
      headerHints: ['punjab national bank', 'pnb'],
    ),
    BankProfile(
      code: 'BOB',
      display: 'Bank of Baroda',
      domains: ['bankofbaroda.co.in'],
      headerHints: ['bank of baroda', 'bob'],
    ),
    BankProfile(
      code: 'UNION',
      display: 'Union Bank of India',
      domains: ['unionbankofindia.co.in'],
      headerHints: ['union bank of india', 'union bank'],
    ),
    BankProfile(
      code: 'BOI',
      display: 'Bank of India',
      domains: ['bankofindia.co.in'],
      headerHints: ['bank of india'],
    ),
    BankProfile(
      code: 'CANARA',
      display: 'Canara Bank',
      domains: ['canarabank.com'],
      headerHints: ['canara bank'],
    ),
    BankProfile(
      code: 'INDIAN',
      display: 'Indian Bank',
      domains: ['indianbank.in'],
      headerHints: ['indian bank'],
    ),
    BankProfile(
      code: 'IOB',
      display: 'Indian Overseas Bank',
      domains: ['iob.in'],
      headerHints: ['indian overseas bank', 'iob'],
    ),
    BankProfile(
      code: 'UCO',
      display: 'UCO Bank',
      domains: ['ucobank.com'],
      headerHints: ['uco bank'],
    ),
    BankProfile(
      code: 'MAHARASHTRA',
      display: 'Bank of Maharashtra',
      domains: ['bankofmaharashtra.in', 'mahabank.co.in'],
      headerHints: ['bank of maharashtra'],
    ),
    BankProfile(
      code: 'CBI',
      display: 'Central Bank of India',
      domains: ['centralbankofindia.co.in'],
      headerHints: ['central bank of india'],
    ),
    BankProfile(
      code: 'PSB',
      display: 'Punjab & Sind Bank',
      domains: ['psbindia.com'],
      headerHints: ['punjab and sind bank', 'punjab & sind bank'],
    ),

    // Private sector
    BankProfile(
      code: 'HDFC',
      display: 'HDFC Bank',
      domains: ['hdfcbank.com'],
      headerHints: ['hdfc bank', 'hdfc'],
    ),
    BankProfile(
      code: 'ICICI',
      display: 'ICICI Bank',
      domains: ['icicibank.com'],
      headerHints: ['icici bank', 'icici'],
    ),
    BankProfile(
      code: 'AXIS',
      display: 'Axis Bank',
      domains: ['axisbank.com'],
      headerHints: ['axis bank', 'axis'],
    ),
    BankProfile(
      code: 'KOTAK',
      display: 'Kotak Mahindra Bank',
      domains: ['kotak.com'],
      headerHints: ['kotak mahindra bank', 'kotak'],
    ),
    BankProfile(
      code: 'INDUSIND',
      display: 'IndusInd Bank',
      domains: ['indusind.com'],
      headerHints: ['indusind bank', 'indusind'],
    ),

    BankProfile(
      code: 'YES',
      display: 'Yes Bank',
      domains: ['yesbank.in'],
      headerHints: ['yes bank'],
    ),
    BankProfile(
      code: 'FEDERAL',
      display: 'Federal Bank',
      domains: ['federalbank.co.in'],
      headerHints: ['federal bank'],
    ),
    BankProfile(
      code: 'IDFCFIRST',
      display: 'IDFC First Bank',
      domains: ['idfcfirstbank.com', 'idfcbank.com'],
      headerHints: ['idfc first bank', 'idfc'],
    ),
    BankProfile(
      code: 'IDBI',
      display: 'IDBI Bank',
      domains: ['idbibank.com'],
      headerHints: ['idbi bank', 'idbi'],
    ),
  ];

  static const Set<String> emailWhitelist = {
    'bobfinancial.com',
    'amex.com',
    'mastercard.com',
    'visacards.com',
    'rupay.co.in',
    'razorpay.com',
    'billdesk.com',
    'cashfree.com',
    'paytm.com',
    'phonepe.com',
  };

  static String? getHeader(List<MessageHeaderDto>? headers, String name) {
    if (headers == null) {
      return null;
    }
    final lower = name.toLowerCase();
    for (final h in headers) {
      if (h.name.toLowerCase() == lower) {
        return h.value;
      }
    }
    return null;
  }

  static String? fromDomain(List<MessageHeaderDto>? headers) {
    final from = getHeader(headers, 'from');
    if (from == null) {
      return null;
    }
    final match = RegExp(r'@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})').firstMatch(from);
    return match?.group(1);
  }

  static DetectedBank detectBank({
    required List<MessageHeaderDto>? headers,
    required String body,
  }) {
    final domain = fromDomain(headers);
    final normalizedDomain = domain?.toLowerCase();
    final fromHdr = getHeader(headers, 'from') ?? '';
    final subject = getHeader(headers, 'subject') ?? '';
    final all = '$fromHdr $subject $body'.toLowerCase();

    for (final b in majorBanks) {
      if (normalizedDomain != null &&
          b.domains.any((d) => normalizedDomain.endsWith(d.toLowerCase()))) {
        return DetectedBank(
            code: b.code, display: b.display, tier: BankTier.major);
      }
      if (b.headerHints
          .any((h) => fromHdr.toLowerCase().contains(h.toLowerCase()))) {
        return DetectedBank(
            code: b.code, display: b.display, tier: BankTier.major);
      }
    }

    // Fallback: Check body for strong bank cues if headers failed
    for (final b in majorBanks) {
      if (all.contains(b.display.toLowerCase()) ||
          all.contains(' ${b.code.toLowerCase()} ')) {
        return DetectedBank(
            code: b.code, display: b.display, tier: BankTier.major);
      }
    }

    return const DetectedBank(tier: BankTier.unknown);
  }

  static bool hasCurrencyAmount(String s) => RegExp(
        r'(?:₹|\binr\b|\brs\.?|\b(?:' + _fxCodes + r')\b)\s*[0-9][\d,]*(?:\s*\.\s*\d{1,2})?',
        caseSensitive: false,
      ).hasMatch(s);

  static bool hasDebitVerb(String s) => RegExp(
        r'\b(debited|amount\s*debited|spent|paid|payment|purchase|charged|withdrawn|withdrawal|pos|upi|imps|neft|rtgs|txn|transaction|autopay|mandate|emi)\b',
        caseSensitive: false,
      ).hasMatch(s);

  static bool hasCreditVerb(String s) => RegExp(
        r'\b(credited|amount\s*credited|received|rcvd|deposit(?:ed)?|salary|refund|reversal|cashback|interest)\b',
        caseSensitive: false,
      ).hasMatch(s);

  static bool hasRefToken(String s) => RegExp(
        r'\b(utr|ref(?:erence)?|order|invoice|a/?c|acct|account|card|vpa|pos|txn)\b',
        caseSensitive: false,
      ).hasMatch(s);

  static bool looksFutureCredit(String s) => RegExp(
        r'\b(can|will|may)\s+be\s+credited\b',
        caseSensitive: false,
      ).hasMatch(s);

  static bool isLikelyPromo(String s) => RegExp(
        r'\b(loan\s+up\s+to|pre[-\s]?approved|apply\s+now|kyc|complete\s+kyc|offer|subscribe|webinar|workshop|newsletter|utm_|unsubscribe|http[s]?://)\b',
        caseSensitive: false,
      ).hasMatch(s);

  static bool passesTxnGate(String text, {String? domain, DetectedBank? bank}) {
    final t = text;
    final hasCurrency = hasCurrencyAmount(t);
    final hasDebitOrCreditVerb = hasDebitVerb(t) || hasCreditVerb(t);
    final hasRefOrCue = hasRefToken(t) ||
        RegExp(
          r'(account\s*(no|number)|txn\s*id|transaction\s*info)',
          caseSensitive: false,
        ).hasMatch(t);

    // obvious promo/future cues
    final promo = isLikelyPromo(t);
    final futureish = looksFutureCredit(t);

    final isGatewayDomain = domain != null &&
        emailWhitelist.any((d) => domain.toLowerCase().endsWith(d));
    final isMajorBank = bank?.tier == BankTier.major;

    if (!hasCurrency || !hasDebitOrCreditVerb) {
      return false;
    }
    if (futureish) {
      return false;
    }

    // For major banks and known gateways:
    // - allow slightly looser conditions, but still block pure promos.
    if (isMajorBank || isGatewayDomain) {
      if (promo && !hasRefOrCue) return false;
      // Currency + verb is enough, ref is a nice-to-have
      return true;
    }

    // For all other/unknown senders:
    // - require ref/txn/account cue and non-promo.
    if (!hasRefOrCue) {
      return false;
    }
    if (promo && !hasRefOrCue) {
      return false;
    }

    return true;
  }

  static String maskSensitive(String s) {
    var t = s;
    // 1. Mask long digit runs (cards/accounts 8-20 length), keep last4
    t = t.replaceAllMapped(
      RegExp(r'\b(?<![₹\.])(\d{4})\d{4,12}(\d{4})\b'),
      (m) => '****${m.group(2)}',
    );

    // 2. Strict OTP/password redaction
    t = t.replaceAll(
        RegExp(r'\b(OTP|ONE[-\s]?TIME\s*PASSWORD)\b.*', caseSensitive: false),
        '[REDACTED OTP]');

    // 3. Email redaction
    t = t.replaceAll(
      RegExp(r'\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b'),
      '[EMAIL]',
    );

    // 4. Phone number redaction
    t = t.replaceAll(
      RegExp(r'(?<!\d)(?:(?:\+91)|(?:91)|0)?\s?[6-9]\d{4}\s?\d{5}(?!\d)'),
      '[PHONE]',
    );

    return t;
  }

  static String? cleanMerchantName(String? raw) {
    if (raw == null) {
      return null;
    }
    var cleaned = raw
        .replaceAll(RegExp(r"""["'`]+"""), ' ')
        .replaceAll(RegExp(r'[^A-Za-z0-9 .&/@-]'), ' ')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();

    // aggressive noise cleaning
    cleaned = cleaned.replaceAll(
        RegExp(
            r'\b(Value Date|Txn Date|Ref No|Reference|Bal|Avl Bal|Ledger|Balance|NEFT|IMPS|RTGS|UPI|MMT/IMPS|Rev|Msg)\b.*',
            caseSensitive: false),
        '');
    cleaned =
        cleaned.replaceAll(RegExp(r'\d{2}/\d{2}/\d{2,4}'), ''); // Remove dates
    cleaned =
        cleaned.replaceAll(RegExp(r'\d{2}:\d{2}:\d{2}'), ''); // Remove times
    cleaned = cleaned.trim();

    if (cleaned.length < 3) {
      return null;
    }
    final upper = cleaned.toUpperCase();
    const skipPhrases = [
      'INFORM YOU THAT',
      'INFORM YOU',
      'INFORM THAT',
      'DEAR',
      'THANK YOU',
      'THANKS',
      'THIS IS TO INFORM',
      'WE INFORM YOU',
      'WE WOULD LIKE TO INFORM',
      'TRANSACTION ALERT',
      'ALERT:',
      'TOTAL CREDIT LIMIT',
      'AVAILABLE LIMIT',
      'CREDIT LIMIT',
      'TOTAL DUE',
      'MINIMUM DUE',
      'TAL CREDIT LIMIT',
      'BLOCK UPI',
      'SMS BLOCK',
      'CALL US',
      'CLICK HERE',
      'UNSUBSCRIBE',
      'TO BLOCK',
      'TO CANCEL',
      'HELP YOU',
      'ALWAYS OPEN TO HELP YOU',
      // Footer / call-to-action text that bank emails put after "to"/"at"
      'CONNECT WITH US',
      'CLARIFICATION',
      'ACCESS YOUR',
      'VIEW YOUR',
      'MONEY QUOTIENT',
      'STATEMENT',
      'CUSTOMER CARE',
      'HELPLINE',
      'NOT INITIATED',
      'NOT DONE BY YOU',
      'IF THIS',
      'REPORT',
      'KNOW MORE',
    ];
    if (RegExp(r'\bOPTION\s*\d').hasMatch(upper)) return null;
    // Check the raw candidate too: the noise cleaning above truncates at
    // "UPI", which turned "BLOCK UPI" into "BLOCK" and slipped past this list.
    final rawUpper = raw.toUpperCase();
    for (final phrase in skipPhrases) {
      if (upper.contains(phrase) || rawUpper.contains(phrase)) {
        return null;
      }
    }

    const stopwords = {
      'INFORM',
      'YOU',
      'YOUR',
      'THAT',
      'ACCOUNT',
      'ACC',
      'A',
      'THE',
      'WE',
      'ARE',
      'IS',
      'TO',
      'FROM',
      'PAYMENT',
      'PAID',
      'THANK',
      'CUSTOMER',
      'CARD',
      'CREDIT',
      'DEBIT',
      'BANK',
      'REF',
      'REFERENCE',
      'TRANSACTION',
      'DETAILS',
      'INFO',
      'NOTICE',
      'BALANCE',
      'AMOUNT',
      'THIS',
      'MESSAGE',
      'SPENT',
      'PURCHASE',
      'AT',
      'FOR',
      'WITH',
      'ERRORS',
      'OMISSIONS',
      'LIABILITY',
      'STRICT',
      'SECURITY',
      'STANDARDS',
      'MAINTAIN'
    };
    final tokens =
        upper.split(RegExp(r'[^A-Z0-9]+')).where((e) => e.isNotEmpty).toList();
    if (tokens.isEmpty) {
      return null;
    }
    final nonStop = tokens.where((w) => !stopwords.contains(w)).length;
    if (nonStop == 0) return null;

    if (upper.contains('ACCOUNT') || upper.contains('ACC.')) return null;
    return upper.trim();
  }

  static String? extractPaidToName(String text) {
    if (text.isEmpty) {
      return null;
    }
    final candidates = <String>[];

    // TYPE A: POS / Swipe / Explicit Purchase
    final posPatterns = [
      RegExp(
          r'\b(?:spent|purchase|transact(?:ion|ed)?|swiped)\s+(?:at|on|with)\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
      RegExp(
          r'\b(?:payment|txn)\s+(?:at|to)\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
    ];
    for (final p in posPatterns) {
      for (final m in p.allMatches(text)) {
        final cleaned = cleanMerchantName(m.group(1));
        if (cleaned != null) candidates.add(cleaned);
      }
    }

    // TYPE B: Online / Digital / P2P
    final onlinePatterns = [
      RegExp(
          r'\b(?:paid|sent|transfer(?:red)?)\s+(?:to|for)\s+(?!ANY\s+ERRORS)([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
      RegExp(r'\b(?:towards|for)\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
    ];
    for (final p in onlinePatterns) {
      for (final m in p.allMatches(text)) {
        final raw = m.group(1) ?? '';
        if (raw.toLowerCase().contains('loan') ||
            raw.toLowerCase().contains('emi')) {
          continue;
        }
        if (raw.trim().toUpperCase().startsWith('ANY ERRORS')) continue;
        final cleaned = cleanMerchantName(raw);
        if (cleaned != null) candidates.add(cleaned);
      }
    }

    // TYPE C: Bills / Utilities / Recharges
    final billPatterns = [
      RegExp(r'\b(?:bill|payment)\s+for\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
      RegExp(
          r'\b(?:recharge|topup)\s+(?:of|for)\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
    ];
    for (final p in billPatterns) {
      for (final m in p.allMatches(text)) {
        final cleaned = cleanMerchantName(m.group(1));
        if (cleaned != null) candidates.add(cleaned);
      }
    }

    // TYPE D: Credits / Income (Strict)
    final creditPatterns = [
      RegExp(
          r'\b(?:received|credited)\s+(?:from|by)\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
      RegExp(r'\bby\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
    ];
    for (final p in creditPatterns) {
      for (final m in p.allMatches(text)) {
        final cleaned = cleanMerchantName(m.group(1));
        if (cleaned != null) candidates.add(cleaned);
      }
    }

    // TYPE E: Special Formats (UPI, Info tags, KV Pairs)
    final metaPatterns = [
      RegExp(r'Merchant\s*Name\s*[:\-]\s*([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
      RegExp(r'credited\s+to\s+(?:your\s+)?(Loan\s+account)',
          caseSensitive: false),
      RegExp(r'\bInfo:\s*([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false),
      RegExp(r'\bUPI\/P2[AM]\/[^\/\s]+\/([^\/\n\r]+)', caseSensitive: false),
    ];
    for (final p in metaPatterns) {
      for (final m in p.allMatches(text)) {
        final cleaned = cleanMerchantName(m.group(1));
        if (cleaned != null) candidates.insert(0, cleaned);
      }
    }

    // FALLBACK: Safe "At" check
    if (candidates.isEmpty) {
      final fallback = RegExp(r'\bat\s+([A-Za-z0-9][A-Za-z0-9 .&/@-]{2,40})',
          caseSensitive: false);
      for (final m in fallback.allMatches(text)) {
        final raw = m.group(1) ?? '';
        if (RegExp(
                r'^(the|my|your|ends|ending|ac|account|txn|ref|rs|inr|usd|home|office)',
                caseSensitive: false)
            .hasMatch(raw)) {
          continue;
        }
        final cleaned = cleanMerchantName(raw);
        if (cleaned != null) candidates.add(cleaned);
      }
    }

    return candidates.isNotEmpty ? candidates.first : null;
  }

  static Map<String, dynamic>? extractCardBillInfo(String text) {
    // simplified return type for purity
    final t = text.toUpperCase();
    if (!(t.contains('CREDIT CARD') || t.contains('CC'))) {
      return null;
    }

    final hasCue = RegExp(
            r'(TOTAL\s*(AMT|AMOUNT)?\s*DUE|MIN(IM)?UM\s*(AMT|AMOUNT)?\s*DUE|DUE\s*DATE|BILL\s*DUE|STATEMENT)',
            caseSensitive: false)
        .hasMatch(text);
    if (!hasCue) {
      return null;
    }

    double? amtAfter(List<RegExp> rxs) {
      for (final rx in rxs) {
        final a = RegExp(
                rx.pattern +
                    r''':?\s*(?:₹|\bINR\b|(?<![A-Z])Rs\.?|\bRs\b)?\s*([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)''',
                caseSensitive: false)
            .firstMatch(text);
        if (a != null) {
          final numStr = (a.group(1) ?? '')
              .replaceAll(',', '')
              .replaceAll(RegExp(r'\s+'), '');
          return double.tryParse(numStr);
        }
      }
      return null;
    }

    // We cannot use DateTime.parse helpers if they depend on other files, so implementing basic date parse here or skipping date for now?
    // Wait, the original code used `_parseLooseDate`. I probably need to copy that helper too or simplify.
    // To keep it simple and pure, I'll return raw strings for dates if needed or reimplement a simple parser.
    // For now, let's omit the date parsing complexity if not strictly needed or copy the loose parser.

    // NOTE: This function is complex. For immediate optimization, I will focus on the heaviest parts: RegEx matching.

    final totalDue = amtAfter([
      RegExp(r'(?:TOTAL|BILL)\s*(?:AMT|AMOUNT)?\s*DUE'),
      RegExp(r'AMOUNT\s*PAYABLE'),
    ]);

    final minDue = amtAfter([
      RegExp(r'MIN(?:IMUM)?\s*(?:AMT|AMOUNT)?\s*DUE'),
    ]);

    DateTime? dueDate =
        amtAfter([RegExp(r'DUE\s*DATE'), RegExp(r'PAY\s*BY')]) != null
            ? null
            : null; // Logic below needs to return DateTime not double

    DateTime? parseDateAfter(List<RegExp> rxs) {
      for (final rx in rxs) {
        final m = RegExp(
                rx.pattern +
                    r'''[:\s-]*(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s*[A-Za-z]{3}\s*\d{2,4})''',
                caseSensitive: false)
            .firstMatch(text);
        if (m != null) {
          return parseLooseDate(m.group(1) ?? '');
        }
      }
      return null;
    }

    dueDate = parseDateAfter([RegExp(r'DUE\s*DATE'), RegExp(r'PAY\s*BY')]);

    // Statement Period Extraction
    DateTime? stmtStart;
    DateTime? stmtEnd;

    // Pattern: "Statement Period: 12/01/2023 to 11/02/2023" or "Billing Cycle: ..."
    final periodRx = RegExp(
        r'(?:Statement\s*Period|Billing\s*Cycle)\s*[:\-]?\s*(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s*[A-Za-z]{3}\s*\d{2,4})\s*(?:to|-)\s*(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s*[A-Za-z]{3}\s*\d{2,4})',
        caseSensitive: false);
    final pMatch = periodRx.firstMatch(text);
    if (pMatch != null) {
      stmtStart = parseLooseDate(pMatch.group(1) ?? '');
      stmtEnd = parseLooseDate(pMatch.group(2) ?? '');
    }

    // Table layout used by e.g. Axis statements: the three headers come first,
    // then the values — "Total Amount Due INR Minimum Amount Due (INR)
    // Payment Due Date (DD-MM-YYYY) 46324.25 Dr 1191 Dr 01/01/2027".
    var tTotal = totalDue;
    var tMin = minDue;
    if (tTotal == null && tMin == null) {
      final table = RegExp(
        r'total\s*(?:amt|amount)?\s*due.{0,40}?min(?:imum)?\s*(?:amt|amount)?\s*due.{0,60}?due\s*date[^0-9]{0,40}([0-9][\d,]*(?:\.\d{1,2})?)\s*(?:dr|cr)?\s+([0-9][\d,]*(?:\.\d{1,2})?)\s*(?:dr|cr)?\s+(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})',
        caseSensitive: false,
        dotAll: true,
      ).firstMatch(text);
      if (table != null) {
        tTotal = double.tryParse(table.group(1)!.replaceAll(',', ''));
        tMin = double.tryParse(table.group(2)!.replaceAll(',', ''));
        dueDate ??= parseLooseDate(table.group(3)!);
      }
    }

    if (tTotal == null && tMin == null) {
      return null;
    }

    return {
      'totalDue': tTotal,
      'minDue': tMin,
      'dueDate': dueDate?.toIso8601String(),
      'statementStart': stmtStart?.toIso8601String(),
      'statementEnd': stmtEnd?.toIso8601String(),
    };
  }

  static DateTime? parseLooseDate(String s) {
    try {
      final a = s.trim();
      final bySlash = RegExp(r'^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$').hasMatch(a);
      if (bySlash) {
        final parts = a.contains('/') ? a.split('/') : a.split('-');
        final d = int.parse(parts[0]);
        final m = int.parse(parts[1]);
        final y = (parts[2].length == 2)
            ? (2000 + int.parse(parts[2]))
            : int.parse(parts[2]);
        return DateTime(y, m, d);
      }
      final byText = RegExp(r'^\d{1,2}\s*[A-Za-z]{3}\s*\d{2,4}$').hasMatch(a);
      if (byText) {
        final m = RegExp(r'[A-Za-z]{3}').firstMatch(a)!.group(0)!.toLowerCase();
        const months = {
          'jan': 1,
          'feb': 2,
          'mar': 3,
          'apr': 4,
          'may': 5,
          'jun': 6,
          'jul': 7,
          'aug': 8,
          'sep': 9,
          'oct': 10,
          'nov': 11,
          'dec': 12
        };
        final d = int.parse(RegExp(r'^\d{1,2}').firstMatch(a)!.group(0)!);
        final yMatch = RegExp(r'\d{2,4}$').firstMatch(a);
        final y = (yMatch != null && yMatch.group(0)!.length == 2)
            ? 2000 + int.parse(yMatch.group(0)!)
            : int.parse(yMatch?.group(0) ?? DateTime.now().year.toString());
        return DateTime(y, months[m]!, d);
      }
      return DateTime.tryParse(a);
    } catch (_) {
      return null;
    }
  }

  // ─── ADDED EXTRACTION METHODS (Ported from GmailService) ───

  static String? extractAccountLast4(String text) {
    final patterns = <RegExp>[
      RegExp(
          r'(?:A\s*/?C(?:COUNT)?|ACCOUNT|ACC(?:OUNT)?)\s*(?:NO\.?|NUMBER|NUM|#|:)?\s*([Xx*\d\s]{4,})',
          caseSensitive: false),
      RegExp(
          r'\bAccount\s*(?:ending|ending\s*in|ending\s*with)?\s*[:=]?\s*([Xx*\d\s]{4,})',
          caseSensitive: false),
    ];
    for (final pattern in patterns) {
      for (final match in pattern.allMatches(text)) {
        final raw = match.group(1);
        if (raw == null) {
          continue;
        }
        final digits = raw.replaceAll(RegExp(r'[^0-9]'), '');
        if (digits.length >= 4) {
          return digits.substring(digits.length - 4);
        }
      }
    }
    return null;
  }

  static bool hasStrongCardCue(String text) {
    final t = text.toUpperCase();
    return RegExp(
            r'(CREDIT\s+CARD|DEBIT\s+CARD|CARD\s*ENDING|CARD\s*NUMBER|CARD\s*NO\b|CARD\s*PAYMENT|CARD\s*PURCHASE|CARD\s*SWIPE|VISA|MASTERCARD|RUPAY|AMEX|DINERS|ATM|POS)',
            caseSensitive: false)
        .hasMatch(t);
  }

  static String? extractCardLast4(String text) {
    if (!hasStrongCardCue(text)) {
      return null;
    }
    final re = RegExp(
        r'(?:ending(?:\s*in)?|xx+|x{2,}|XXXX|XX|last\s*digits|last\s*4|card\s*no\.?)\s*[-:]?\s*([0-9]{4})',
        caseSensitive: false);
    return re.firstMatch(text)?.group(1);
  }

  static const _fxCodes =
      'USD|EUR|GBP|AED|SGD|JPY|AUD|CAD|CHF|HKD|THB|MYR|SAR|QAR|NZD|CNY';

  /// Normalises ₹ / INR / Rs / Rs. to "INR"; FX codes are upper-cased.
  static String _normCurrency(String raw) {
    final r = raw.trim().toUpperCase().replaceAll('.', '');
    if (r == '₹' || r == 'INR' || r == 'RS') return 'INR';
    return r;
  }

  /// The amount a bank/gateway template states with an explicit label
  /// ("Amount Debited: INR 100.00", "Transaction Amount: USD 17.7",
  /// "Amount Paid ₹1,748"). Returns {'amount': double, 'currency': String}.
  /// An explicit 0.00 is returned as 0 so callers can drop the message —
  /// e.g. an AutoPay/mandate set-up mail stating "Transaction Amount: INR 0.00"
  /// and "Max Limit: INR 35998.51" must not become a ₹35,998 expense.
  static Map<String, dynamic>? explicitAmount(String text) {
    final rx = RegExp(
      r'(amount\s*(?:debited|credited|paid|refunded)|transaction\s*amount|txn\s*amount|total\s*(?:amount|paid)|amount\s*paid|grand\s*total|order\s*total|net\s*amount|final\s*amount)\s*[:\-]?\s*(?:of\s*)?(₹|INR|Rs\.?|' +
          _fxCodes +
          r')\s*\.?\s*([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
      caseSensitive: false,
    );
    final m = rx.firstMatch(text);
    if (m == null) return null;
    final v = double.tryParse(
        (m.group(3) ?? '').replaceAll(',', '').replaceAll(RegExp(r'\s+'), ''));
    if (v == null) return null;
    return {'amount': v, 'currency': _normCurrency(m.group(2) ?? 'INR')};
  }

  /// Amounts right after these words are limits/caps, never the spend.
  static final RegExp _limitCue = RegExp(
    r'(limit|max(?:imum)?\s*(?:amt|amount)?|credit\s*line|lmt)\s*[:\-]?\s*$',
    caseSensitive: false,
  );

  static double? extractTxnAmount(String text, {String? direction}) {
    if (text.isEmpty) {
      return null;
    }

    final labeled = explicitAmount(text);
    if (labeled != null && labeled['currency'] == 'INR') {
      return labeled['amount'] as double;
    }

    final strongPatterns = <RegExp>[
      RegExp(
          r'(?:Grand\s*Total|Total\s*Paid|Amount\s*Paid|Total\s*Amount|Net\s*Amount|Final\s*Amount)[^0-9\n]{0,30}(?:₹|INR|Rs\.?)\s*([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
          caseSensitive: false),
    ];

    for (final rx in strongPatterns) {
      final m = rx.firstMatch(text);
      if (m != null) {
        final numStr = (m.group(1) ?? '')
            .replaceAll(',', '')
            .replaceAll(RegExp(r'\s+'), '');
        final val = double.tryParse(numStr);
        if (val != null && val > 0) return val;
      }
    }

    final amountPatterns = <RegExp>[
      RegExp(
          r'(?:₹|\bINR\b|(?<![A-Z])Rs\.?|\bRs\b)\s*([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
          caseSensitive: false),
      RegExp(r'\bamount\s+of\s+([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
          caseSensitive: false),
    ];
    final balanceCue = RegExp(
        r'(A/?c\.?\s*Bal|Ac\s*Bal|AVL\s*Bal|Avail(?:able)?\s*Bal(?:ance)?|Closing\s*Balance|Current\s*Balance|Ledger\s*Balance|Passbook\s*Balance|\bBal(?:ance)?\b)',
        caseSensitive: false);
    final creditCues = RegExp(
        r'(has\s*been\s*credited|credited\s*(?:by|with)?|received|rcvd|deposit(?:ed)?|salary|refund|reversal)',
        caseSensitive: false);
    final debitCues = RegExp(
        r'(has\s*been\s*debited|debited|spent|paid|payment|withdrawn|withdrawal|pos|upi|imps|neft|rtgs|purchase|txn|transaction)',
        caseSensitive: false);

    Iterable<RegExpMatch> cueMatches;
    final dir = direction?.toLowerCase();
    if (dir == 'credit') {
      cueMatches = creditCues.allMatches(text);
    } else if (dir == 'debit') {
      cueMatches = debitCues.allMatches(text);
    } else {
      final merged = <RegExpMatch>[
        ...creditCues.allMatches(text),
        ...debitCues.allMatches(text)
      ]..sort((a, b) => a.start.compareTo(b.start));
      cueMatches = merged;
    }

    double? firstNonBalanceAfter(int start, int window) {
      final end = math.min(text.length, start + window);
      if (start >= end) return null;
      final windowText = text.substring(start, end);
      double? best;
      var bestIndex = 1 << 30;
      for (final rx in amountPatterns) {
        for (final m in rx.allMatches(windowText)) {
          final absoluteStart = start + m.start;
          final lookbackStart = math.max(0, absoluteStart - 40);
          final lookback = text.substring(lookbackStart, absoluteStart);
          if (balanceCue.hasMatch(lookback)) continue;
          if (_limitCue.hasMatch(lookback)) continue;
          final numStr = (m.group(1) ?? '')
              .replaceAll(',', '')
              .replaceAll(RegExp(r'\s+'), '');
          final value = double.tryParse(numStr);
          if (value != null && value > 0 && absoluteStart < bestIndex) {
            bestIndex = absoluteStart;
            best = value;
          }
        }
      }
      return best;
    }

    for (final cue in cueMatches) {
      final v = firstNonBalanceAfter(cue.end, 80);
      if (v != null) return v;
    }

    double? fallback;
    var fallbackIdx = 1 << 30;
    for (final rx in amountPatterns) {
      for (final m in rx.allMatches(text)) {
        final absoluteStart = m.start;
        final lookbackStart = math.max(0, absoluteStart - 40);
        final lookback = text.substring(lookbackStart, absoluteStart);
        if (balanceCue.hasMatch(lookback)) continue;
        if (_limitCue.hasMatch(lookback)) continue;
        final numStr = (m.group(1) ?? '')
            .replaceAll(',', '')
            .replaceAll(RegExp(r'\s+'), '');
        final value = double.tryParse(numStr);
        if (value != null && value > 0 && absoluteStart < fallbackIdx) {
          fallbackIdx = absoluteStart;
          fallback = value;
        }
      }
    }
    return fallback;
  }

  static double? extractPostTxnBalance(String text) {
    if (text.isEmpty) {
      return null;
    }
    final patterns = <RegExp>[
      RegExp(
          r'(?:A/?c\.?\s*Bal(?:\.|\s*is)?|Ac\s*Bal|AVL\s*Bal|Avail(?:able)?\s*Bal(?:ance)?|Closing\s*Balance)\s*(?:is\s*)?(?:₹|\bINR\b|(?<![A-Z])Rs\.?|\bRs\b)?\s*([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
          caseSensitive: false),
      RegExp(
          r'\b(?:balance|bal)\s*(?:is|:)?\s*(?:₹|\bINR\b|(?<![A-Z])Rs\.?|\bRs\b)?\s*([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
          caseSensitive: false),
    ];
    for (final rx in patterns) {
      final match = rx.firstMatch(text);
      if (match != null) {
        final numStr = (match.group(1) ?? '')
            .replaceAll(',', '')
            .replaceAll(RegExp(r'\s+'), '');
        final value = double.tryParse(numStr);
        if (value != null && value > 0) {
          return value;
        }
      }
    }
    return null;
  }

  static double? extractAnyInr(String text) {
    final rxs = <RegExp>[
      RegExp(
          r'(?:₹|\bINR\b|(?<![A-Z])Rs\.?|\bRs\b)\s*([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
          caseSensitive: false),
      RegExp(r'\bamount\s+of\s+([0-9][\d,]*(?:\s*\.\s*\d{1,2})?)',
          caseSensitive: false),
    ];
    for (final rx in rxs) {
      for (final m in rx.allMatches(text)) {
        final lookback = text.substring(math.max(0, m.start - 40), m.start);
        if (_limitCue.hasMatch(lookback)) continue;
        final numStr = (m.group(1) ?? '')
            .replaceAll(',', '')
            .replaceAll(RegExp(r'\s+'), '');
        final v = double.tryParse(numStr);
        if (v != null && v > 0) {
          return v;
        }
      }
    }
    return null;
  }

  static Map<String, dynamic>? extractFx(String text) {
    // Labeled form first: "Transaction Amount: USD 17.7", "Amount: EUR 1,204.50"
    final labeled = explicitAmount(text);
    if (labeled != null && labeled['currency'] != 'INR') {
      final amt = labeled['amount'] as double;
      if (amt > 0) return {'currency': labeled['currency'], 'amount': amt};
    }
    final generic = RegExp(
      r'(?:spent|purchase|txn|transaction|charged|amount)\s*(?:of\s*)?[:\-]?\s*(' +
          _fxCodes +
          r')\s*([0-9][\d,]*(?:\.[0-9]+)?)',
      caseSensitive: false,
    ).firstMatch(text);
    if (generic != null) {
      final amt = double.tryParse((generic.group(2) ?? '').replaceAll(',', ''));
      if (amt != null && amt > 0) {
        return {'currency': generic.group(1)!.toUpperCase(), 'amount': amt};
      }
    }
    final pats = <RegExp>[
      RegExp(
          r'(spent|purchase|txn|transaction|charged)\s+(usd|eur|gbp|aed|sgd|jpy|aud|cad)\s*([0-9]+(?:\.[0-9]+)?)',
          caseSensitive: false),
      RegExp(
          r'\b(usd|eur|gbp|aed|sgd|jpy|aud|cad)\s*([0-9]+(?:\.[0-9]+)?)\b\s*(spent|purchase|txn|transaction|charged)',
          caseSensitive: false),
      RegExp(
          r'(txn|transaction)\s*of\s*(usd|eur|gbp|aed|sgd|jpy|aud|cad)\s*([0-9]+(?:\.[0-9]+)?)',
          caseSensitive: false),
    ];
    for (final re in pats) {
      final m = re.firstMatch(text);
      if (m != null) {
        final g = m.groups([1, 2, 3]);
        String cur;
        String amtStr;
        if (re.pattern.startsWith('(spent')) {
          cur = g[1]!.toUpperCase();
          amtStr = g[2]!;
        } else if (re.pattern.startsWith(r'\b(usd')) {
          cur = g[0]!.toUpperCase();
          amtStr = g[1]!;
        } else {
          cur = g[1]!.toUpperCase();
          amtStr = g[2]!;
        }
        final amt = double.tryParse(amtStr);
        if (amt != null && amt > 0) {
          return {'currency': cur, 'amount': amt};
        }
      }
    }
    return null;
  }

  static String? inferDirection(String body) {
    final lower = body.toLowerCase();
    if (lower.contains('credited to your loan') ||
        lower.contains('credited to loan') ||
        lower.contains('payment of') && lower.contains('loan account')) {
      return 'debit';
    }
    // 1) Explicit template labels are decisive ("Amount Credited: INR 88000").
    //    Previously the generic word "transaction" in "summary of your
    //    transaction: Amount Credited" made credits come out as debits.
    final labelCredit =
        RegExp(r'amount\s*credited\s*[:\-]').firstMatch(lower)?.start;
    final labelDebit =
        RegExp(r'amount\s*debited\s*[:\-]').firstMatch(lower)?.start;
    if (labelCredit != null && labelDebit == null) return 'credit';
    if (labelDebit != null && labelCredit == null) return 'debit';
    if (labelCredit != null && labelDebit != null) {
      return labelCredit < labelDebit ? 'credit' : 'debit';
    }
    // Completed refunds are money coming back.
    if (RegExp(r'refund(?:ed)?\s*(?:of\s*\S+\s*)?(?:has\s*been\s*|is\s*)?(?:processed|credited|completed|successful)')
        .hasMatch(lower)) {
      return 'credit';
    }
    // Card-template words that are not about money coming in: "Total Credit
    // Limit", "credit cards", "Credit/Debit Card number", "available credit".
    final cleaned = lower
        .replaceAll(RegExp(r'\bcredit\s*/\s*debit\b'), '')
        .replaceAll(RegExp(r'\bcredit\s+cards?\b'), '')
        .replaceAll(RegExp(r'\bdebit\s+cards?\b'), '')
        .replaceAll(RegExp(r'\b(?:total\s*|available\s*|avl\.?\s*)?credit\s*(?:limit|line|lmt)\b'), '')
        .replaceAll(RegExp(r'\bavailable\s*credit\b'), '');
    // 2) Strong verbs: if both kinds appear, the earliest one describes the
    //    user's own account ("₹500 debited from your a/c … credited to VPA x").
    final strongCreditM = RegExp(
            r'(has\s*been\s*credited|credited\s*(?:to|by|with|in)|amount\s*credited|salary\s*credited)',
            caseSensitive: false)
        .firstMatch(lower); // same string as strongDebitM, so positions compare
    final strongDebitM = RegExp(
            r'(has\s*been\s*debited|debited|amount\s*debited|has\s*been\s*(?:charged|spent)|paid\s*successfully|payment\s*(?:is\s*|was\s*)?successful|card\s*transaction\s*:?\s*transaction\s*amount|\bspent\s*(?:on|at|via)\b|(?:inr|rs\.?|₹)\s*[\d,]+(?:\.\d+)?\s*spent|auto\s*pay[^.\n]{0,80}processed)',
            caseSensitive: false)
        .firstMatch(lower);
    final strongCredit = strongCreditM != null;
    final strongDebit = strongDebitM != null;
    if (strongCredit && !strongDebit) {
      return 'credit';
    }
    if (strongDebit && !strongCredit) {
      return 'debit';
    }
    if (strongCredit && strongDebit) {
      return strongCreditM.start < strongDebitM.start ? 'credit' : 'debit';
    }
    final isDR = RegExp(r'\bdr\b').hasMatch(cleaned);
    final isCR = RegExp(r'\bcr\b').hasMatch(cleaned);
    final hasAutopay =
        RegExp(r'\b(auto[-\s]?debit|autopay|nach|e-?mandate|mandate)\b')
            .hasMatch(cleaned);
    final debit =
        RegExp(r'\b(debit(?:ed)?|spent|purchase|paid|payment|pos|upi(?:\s*payment)?|imps|neft|rtgs|withdrawn|withdrawal|atm|charge[ds]?|recharge(?:d)?|bill\s*paid|transaction|txn)\b',
                    caseSensitive: false)
                .hasMatch(cleaned) ||
            hasAutopay;
    final credit = RegExp(
            r'\b(credit(?:ed)?|received|rcvd|deposit(?:ed)?|salary|refund|reversal|cashback|interest)\b',
            caseSensitive: false)
        .hasMatch(cleaned);
    if ((debit || isDR) && !(credit || isCR)) {
      return 'debit';
    }
    if ((credit || isCR) && !(debit || isDR)) {
      return 'credit';
    }
    // Neutral words ("transaction", "txn", "payment") deliberately excluded:
    // they appear in credit alerts too.
    final dIdx = RegExp(
                r'\bdebit|\bspent\b|\bpurchase|\bpaid\b|\bdr\b|auto[-\s]?debit|autopay|\bnach\b|mandate',
                caseSensitive: false)
            .firstMatch(cleaned)
            ?.start ??
        -1;
    final cIdx = RegExp(
                r'\bcredit(?!\s*card)|\breceived\b|\brcvd\b|\bdeposit|\bsalary\b|\brefund|\bcr\b',
                caseSensitive: false)
            .firstMatch(cleaned)
            ?.start ??
        -1;
    if (dIdx >= 0 && cIdx >= 0) {
      return dIdx < cIdx ? 'debit' : 'credit';
    }
    return null;
  }

  /// Cuts text that bank templates put right after a merchant name
  /// ("CHAI CHURI AXIS BANK CREDIT CARD NO. XX4777 DATE & TIME ...").
  static String trimMerchantTail(String v) {
    final cut = RegExp(
      r'\s+(?:(?:AXIS|HDFC|ICICI|SBI|KOTAK|YES|IDFC|INDUSIND|FEDERAL|RBL|AU)\s+BANK\b|BANK\b|CREDIT\s+CARD\b|DEBIT\s+CARD\b|CARD\s+NO\b|DATE\b|ON\s+\d|AT\s+\d|AVAILABLE\b|AVL\b|REF\b|UPI\b|AUTOPAY\s+ID\b)',
    ).firstMatch(v);
    return (cut != null ? v.substring(0, cut.start) : v).trim();
  }

  /// Whole-word test on upper-case text. A bare indexOf made the brand "VI"
  /// match SERVICE / VIEW / PROVIDED and "OLA" match COLA.
  static int wordIndex(String upper, String word) {
    final m = RegExp('(?<![A-Z0-9])${RegExp.escape(word)}(?![A-Z0-9])')
        .firstMatch(upper);
    return m?.start ?? -1;
  }

  /// Merchant/payee from explicit fields only (`Merchant Name: X`,
  /// `UPI/P2M/<ref>/X`), which are far more reliable than free-text guesses.
  static String? metaMerchant(String text) {
    final t = text.toUpperCase();
    final m1 = RegExp(r'MERCHANT\s*NAME\s*[:\-]?\s*([A-Z0-9&\.\-\*/ ]{2,60})')
        .firstMatch(t);
    if (m1 != null) {
      // also drop trailing store/terminal codes: "UPWORK -972" → "UPWORK"
      final raw = trimMerchantTail(m1.group(1)!.trim())
          .replaceAll(RegExp(r'\s*[-*#]\s*\d+$'), '');
      final c = cleanMerchantName(raw);
      if (c != null) return c;
    }
    final mUpi = RegExp(r'\bUPI\/P2[AM]\/[^\/\s]+\/([^\/\n\r]+)').firstMatch(t);
    if (mUpi != null) {
      final raw = trimMerchantTail(mUpi.group(1)!.trim());
      final c = cleanMerchantName(raw.split(RegExp(r'\s{2,}|\s+IF\s')).first);
      if (c != null) return c;
    }
    return null;
  }

  static String? guessMerchantSmart(String text) {
    final t = text.toUpperCase();

    // 1) explicit "Merchant Name:" / UPI payee
    final meta = metaMerchant(text);
    if (meta != null) return meta;

    // 2) “for <merchant>” after autopay/purchase/txn cues
    final m2 = RegExp(
            r'\b(AUTOPAY|AUTO[-\s]?DEBIT|TXN|TRANSACTION|PURCHASE|PAYMENT)\b[^A-Z0-9]{0,40}\bFOR\b\s*([A-Z0-9&\.\-\* ]{3,40})')
        .firstMatch(t);
    if (m2 != null) {
      final v = cleanMerchantName(trimMerchantTail(m2.group(2)!.trim()));
      if (v != null) {
        return v;
      }
    }

    // 3) known brands (quick path)
    final known = <String>[
      'OPENAI',
      'NETFLIX',
      'AMAZON PRIME',
      'PRIME VIDEO',
      'SPOTIFY',
      'YOUTUBE',
      'GOOGLE *YOUTUBE',
      'APPLE.COM/BILL',
      'APPLE',
      'MICROSOFT',
      'ADOBE',
      'SWIGGY',
      'ZOMATO',
      'HOTSTAR',
      'DISNEY+ HOTSTAR',
      'SONYLIV',
      'AIRTEL',
      'JIO',
      'VI',
      'HATHWAY',
      'ACT FIBERNET',
      'BOOKMYSHOW',
      'BIGTREE',
      'OLA',
      'UBER',
      'IRCTC',
      'REDBUS',
      'AMAZON',
      'FLIPKART',
      'MEESHO',
      'BLINKIT',
      'ZEPTO'
    ];
    for (final k in known) {
      final idx = wordIndex(t, k);
      if (idx >= 0) {
        final windowStart = idx - 60 < 0 ? 0 : idx - 60;
        final windowEnd = idx + 60 > t.length ? t.length : idx + 60;
        final w = t.substring(windowStart, windowEnd);
        final nearVerb =
            hasDebitVerb(w) || hasCreditVerb(w); // Removed _ prefix
        final nearAmt = hasCurrencyAmount(w); // Removed _ prefix
        if (nearVerb || nearAmt) {
          return k;
        }
      }
    }

    // 4) “at|to <merchant>” — only if it survives the junk filter
    // ("TO BLOCK UPI", "CONNECT WITH US ..." used to land here).
    for (final m3 in RegExp(r'\b(AT|TO)\b\s*([A-Z0-9&\.\-\* ]{3,40})')
        .allMatches(t)) {
      final v = cleanMerchantName(trimMerchantTail(m3.group(2)!.trim()));
      if (v != null &&
          !RegExp(r'^(THE|MY|YOUR|ENDS|ENDING|AC|ACCOUNT|TXN|REF|RS|INR|USD|HOME|OFFICE|BLOCK|ANY)\b')
              .hasMatch(v)) {
        return v;
      }
    }

    return null;
  }

  static bool isCard(String? instrument) =>
      instrument != null &&
      {'CREDIT CARD', 'DEBIT CARD', 'CARD', 'ATM', 'POS'}
          .contains(instrument.toUpperCase());

  static String? inferInstrument(String text) {
    final t = text.toUpperCase();
    final hasEmiCue =
        RegExp(r'\b(EMI|AUTOPAY|AUTO[- ]?DEBIT|NACH|E-?MANDATE|MANDATE)\b')
            .hasMatch(t);
    final accountLast4 = extractAccountLast4(text); // Removed _ prefix
    final hasCardCue = hasStrongCardCue(text); // Removed _ prefix

    if (hasEmiCue && accountLast4 != null) return 'Bank Account';

    if (RegExp(r'\bUPI\b').hasMatch(t) || t.contains('VPA')) return 'UPI';
    if (RegExp(r'\bIMPS\b').hasMatch(t)) return 'IMPS';
    if (RegExp(r'\bNEFT\b').hasMatch(t)) return 'NEFT';
    if (RegExp(r'\bRTGS\b').hasMatch(t)) return 'RTGS';
    if (RegExp(r'\bATM\b').hasMatch(t)) return 'ATM';
    if (RegExp(r'\bPOS\b').hasMatch(t)) return 'POS';
    if (RegExp(r'WALLET|PAYTM WALLET|AMAZON PAY', caseSensitive: false)
        .hasMatch(text)) {
      return 'Wallet';
    }
    if (RegExp(r'NETBANKING|NET BANKING', caseSensitive: false)
        .hasMatch(text)) {
      return 'NetBanking';
    }

    if (hasCardCue) {
      if (RegExp(r'\bDEBIT CARD\b').hasMatch(t) ||
          RegExp(r'\bDC\b').hasMatch(t) ||
          RegExp(r'\bATM\b|\bPOS\b').hasMatch(t)) {
        return 'Debit Card';
      }
      if (RegExp(r'\bCREDIT CARD\b').hasMatch(t) ||
          RegExp(r'\bCC\b').hasMatch(t) ||
          RegExp(r'VISA|MASTERCARD|RUPAY|AMEX|DINERS').hasMatch(t)) {
        return 'Credit Card';
      }
      return 'Card';
    }

    if (accountLast4 != null) return 'Bank Account';

    return null;
  }

  static String? inferCardNetwork(String text) {
    final t = text.toUpperCase();
    if (t.contains('VISA')) return 'VISA';
    if (t.contains('MASTERCARD') || t.contains('MASTER CARD')) {
      return 'MASTERCARD';
    }
    if (t.contains('RUPAY') || t.contains('RU-PAY')) return 'RUPAY';
    if (t.contains('AMEX') || t.contains('AMERICAN EXPRESS')) return 'AMEX';
    if (t.contains('DINERS')) return 'DINERS';
    return null;
  }

  static String? guessIssuerBankFromBody(String body) {
    final t = body.toUpperCase();
    if (t.contains('HDFC')) {
      return 'HDFC';
    }
    if (t.contains('ICICI')) {
      return 'ICICI';
    }
    if (t.contains('SBI')) {
      return 'SBI';
    }
    if (t.contains('AXIS')) {
      return 'AXIS';
    }
    if (t.contains('KOTAK')) {
      return 'KOTAK';
    }
    if (t.contains('YES')) {
      return 'YES';
    }
    if (t.contains('IDFC')) {
      return 'IDFC';
    }
    if (t.contains('BANK OF BARODA') || t.contains('BOB')) {
      return 'BOB';
    }
    return null;
  }

  static Map<String, double> extractCreditCardMetadata(String text) {
    final Map<String, double> meta = {};

    double? parseAmt(String raw) {
      final numStr = raw.replaceAll(RegExp(r'[^0-9.]'), '');
      return double.tryParse(numStr);
    }

    final avlRx = RegExp(
      r'(?:Avl|Available)\s*(?:Cr|Credit)?\s*(?:Lmt|Limit|Bal|Balance)[\s:-]*(?:Rs\.?|INR)?\s*([0-9,]+(?:\.\d{1,2})?)',
      caseSensitive: false,
    );
    final avlMatch = avlRx.firstMatch(text);
    if (avlMatch != null) {
      final v = parseAmt(avlMatch.group(1)!);
      if (v != null) meta['availableLimit'] = v;
    }

    final totRx = RegExp(
      r'(?:Total|Max)\s*(?:Cr|Credit)?\s*(?:Lmt|Limit)[\s:-]*(?:Rs\.?|INR)?\s*([0-9,]+(?:\.\d{1,2})?)',
      caseSensitive: false,
    );
    final totMatch = totRx.firstMatch(text);
    if (totMatch != null) {
      final v = parseAmt(totMatch.group(1)!);
      if (v != null) meta['totalLimit'] = v;
    }

    final ptsRx = RegExp(
      r'(?:Reward|Loyalty)\s*Points(?:\s*Balance)?(?:[\s:-]+|(?:\s+is\s+))([0-9,]+)',
      caseSensitive: false,
    );
    final ptsMatch = ptsRx.firstMatch(text);
    if (ptsMatch != null) {
      final v = parseAmt(ptsMatch.group(1)!);
      if (v != null) meta['rewardPoints'] = v;
    }

    return meta;
  }

  static String? extractUpiVpa(String text) {
    const handles = [
      'ybl',
      'okaxis',
      'oksbi',
      'okhdfcbank',
      'okicici',
      'ibl',
      'upi',
      'paytm',
      'apl',
      'axisbank',
      'hdfcbank',
      'icici',
      'sbi',
      'idfcbank',
      'kotak',
    ];
    final re = RegExp(
      '\\b([a-zA-Z0-9.\\-_]{2,})@(${handles.join('|')})\\b',
      caseSensitive: false,
    );
    return re.firstMatch(text)?.group(0);
  }

  static String? extractUpiSenderName(String text) {
    final rx = RegExp(
      r'\bUPI\/P2[AM]\/[^\/\s]+\/([^\/\n\r]+)',
      caseSensitive: false,
    );
    final m = rx.firstMatch(text); // Case insensitive matching on original text
    if (m != null) {
      final raw = (m.group(1) ?? '').trim();
      // Filter out bank names if they appear in the name slot
      if (raw.isNotEmpty &&
          !RegExp(r'(HDFC|ICICI|SBI|AXIS|KOTAK|YES|IDFC|BANK|UPI)',
                  caseSensitive: false)
              .hasMatch(raw)) {
        return raw;
      }
      return raw;
    }
    return null;
  }

  static Map<String, double> extractFees(String text) {
    final Map<String, double> out = {};
    double? firstAmountAfter(RegExp pat) {
      final m = pat.firstMatch(text);
      if (m == null) {
        return null;
      }
      final after = text.substring(m.end);
      final a = RegExp(
              r'(?:₹|\bINR\b|(?<![A-Z])Rs\.?|\bRs\b)\s*([0-9][\d,]*(?:\.\d{1,2})?)',
              caseSensitive: false)
          .firstMatch(after);
      if (a != null) {
        final v = double.tryParse((a.group(1) ?? '').replaceAll(',', ''));
        return v;
      }
      return null;
    }

    final pairs = <String, RegExp>{
      'convenience': RegExp(
          r'\b(convenience\s*fee|conv\.?\s*fee|gateway\s*charge)\b',
          caseSensitive: false),
      'gst': RegExp(r'\b(GST|IGST|CGST|SGST)\b', caseSensitive: false),
      'markup': RegExp(r'\b(markup|forex\s*markup|intl\.?\s*markup)\b',
          caseSensitive: false),
      'surcharge':
          RegExp(r'\b(surcharge|fuel\s*surcharge)\b', caseSensitive: false),
      'late_fee': RegExp(r'\b(late\s*fee|late\s*payment\s*fee|penalty)\b',
          caseSensitive: false),
      'processing': RegExp(r'\b(processing\s*fee)\b', caseSensitive: false),
    };

    pairs.forEach((k, rx) {
      final v = firstAmountAfter(rx);
      if (v != null && v > 0) out[k] = v;
    });
    return out;
  }

  static String cleanNoteSimple(String raw) {
    var t = raw.trim();
    // remove obvious OTP lines
    t = t.replaceAll(
        RegExp(r'(^|\s)(OTP|One[-\s]?Time\s*Password)\b[^\n]*',
            caseSensitive: false),
        '');
    // collapse whitespace
    t = t.replaceAll(RegExp(r'\s+'), ' ').trim();
    // keep it short
    if (t.length > 220) t = '${t.substring(0, 220)}…';
    return t;
  }

  static String preview(String raw) {
    var p = raw.replaceAll(RegExp(r'\s+'), ' ').trim();
    if (p.length > 80) p = '${p.substring(0, 80)}…';
    return p;
  }

  // ── Transaction-vs-notice classification ──────────────────────────────────

  /// Phrases that only appear when money actually moved (or a receipt for it).
  /// Bank marketing mails mention ₹ amounts and "card"/"account" too, so the
  /// old currency+verb gate let them through as expenses.
  static bool hasStrongTxnPhrase(String text) => RegExp(
        r'(amount\s*(?:debited|credited|paid|refunded)|(?:has\s*been|is|was)\s*(?:debited|credited|deducted|charged|spent|withdrawn)|debited\s*(?:from|for|with|by|to)|credited\s*(?:to|with|by|in(?:to)?)|transaction\s*amount|txn\s*amount|\bspent\s*(?:₹|inr|rs\.?|' +
            _fxCodes +
            r'|on|at)|(?:inr|rs\.?|₹)\s*[\d,]+(?:\.\d+)?\s*spent|(?:paid|sent)\s*(?:₹|inr|rs\.?)|you\s*(?:have\s*)?(?:paid|spent|sent|received)\b|payment\s*(?:is\s*|was\s*|has\s*been\s*)?(?:successful|received|completed|done)|paid\s*successfully|total\s*paid|order\s*total|grand\s*total|refund(?:ed)?\s*(?:of\s*\S+\s*)?(?:has\s*been\s*|is\s*)?(?:processed|credited|completed|successful)|\bwithdrawn\b|withdrawal\s*of|purchase\s*of|charged\s*(?:₹|inr|rs\.?)|towards\s*your\s*emi|emi\s*(?:of|for|paid|debited)|salary\s*credited|payment\s*summary|auto\s*pay[^.\n]{0,80}processed|(?:has\s*been|was)\s*processed\s*on\s*your|payment\s*status\s*[:\-]?\s*(?:confirmed|approved|success)|tax\s*invoice|invoice\s*(?:value|amount|total))',
        caseSensitive: false,
      ).hasMatch(text);

  /// Why a message that mentions money is NOT a transaction, or null.
  static String? nonTransactionalReason(String text) {
    final t = text.toLowerCase();
    // Statement / bill-generated notices: these create bill reminders, never
    // expenses (the individual card spends are the expenses).
    final strongStatement = RegExp(
            r'(please\s*find\s*(?:enclosed|attached)\s*(?:your|the)?[^.\n]{0,60}statement|statement\s*(?:for|of)\s*[^.\n]{0,40}(?:is\s*ready|has\s*been\s*generated|is\s*attached)|statement\s*(?:generated|ready)|bill\s*(?:generated|ready))')
        .hasMatch(t);
    // Footer links ("view your e-statement") also appear in real alerts, so
    // they only count when nothing in the mail says money moved.
    final weakStatement =
        RegExp(r'(e-?statement|access\s*your\s*statement)').hasMatch(t);
    if (strongStatement || (weakStatement && !hasStrongTxnPhrase(text))) {
      return 'statement_notice';
    }
    // Refund *initiated* is a promise; the money arrives later as a credit.
    if (RegExp(r'refund\s*(?:has\s*been\s*|is\s*|was\s*)?initiated|initiated\s*(?:a\s*|the\s*)?refund|rrn\s*for\s*refund')
            .hasMatch(t) &&
        !RegExp(r'refund(?:ed)?\s*(?:has\s*been\s*|is\s*)?(?:processed|credited|completed)')
            .hasMatch(t)) {
      return 'refund_initiated';
    }
    // Declined card transactions — no money moved. ("failed" EMI/SI mails are
    // kept: the writer turns those into critical alerts.)
    if (RegExp(r'(?:has\s*been|was|is|got)\s*declined|transaction\s*declined')
        .hasMatch(t)) {
      return 'declined';
    }
    // Pre-debit notices ("upcoming autopay transaction", "will be debited").
    if (RegExp(r'upcoming\s*(?:auto\s*pay|autopay|debit|emi|payment)|will\s*be\s*(?:debited|charged|deducted)')
        .hasMatch(t)) {
      return 'upcoming_debit';
    }
    // Mandate / AutoPay registration — no money moved.
    if (RegExp(r'(mandate|autopay|auto\s*pay|e-?mandate|standing\s*instruction)[^.\n]{0,40}(registered|created|set\s*up|activated|registration)')
        .hasMatch(t)) {
      return 'mandate_setup';
    }
    // Marketing: several promo cues and no strong transaction phrase.
    const promo = [
      'click here', 'know more', 'money quotient', 'exclusive', 'offer',
      'benefit', 'privilege', 'best seats', 'pre-approved', 'preapproved',
      'apply now', 'upgrade', 'limited period', 'book now', 'earn up to',
      'reward points', 'cashback up to', 'invite', 'webinar', 'unsubscribe',
    ];
    final hits = promo.where(t.contains).length;
    if (hits >= 2 && !hasStrongTxnPhrase(text)) return 'marketing';
    return null;
  }

  /// UPI person-to-person transfer (UPI/P2A/…), not a merchant purchase.
  static bool isP2PTransfer(String text) =>
      RegExp(r'\bUPI\/P2A\/', caseSensitive: false).hasMatch(text);

  /// Loan EMI context. AutoPay alone (e.g. a software subscription) is not an
  /// EMI and must not get the "Paid towards your EMI" note / loan category.
  static bool isEmiCue(String text) => RegExp(
        r'\b(EMI|NACH|LOAN\s*(?:A/?C|ACCOUNT|REPAYMENT|INSTAL+MENT))\b',
        caseSensitive: false,
      ).hasMatch(text);

  /// Rough INR per unit, used only when a card alert states a foreign amount
  /// and no INR amount. Stored with fx.inrEstimated=true so UIs show "≈".
  /// Approximate reference values — replace with live rates when available.
  static const Map<String, double> approxInrPerUnit = {
    'USD': 88.0, 'EUR': 102.0, 'GBP': 117.0, 'AED': 24.0, 'SGD': 68.0,
    'JPY': 0.58, 'AUD': 58.0, 'CAD': 63.0, 'CHF': 110.0, 'HKD': 11.3,
    'THB': 2.7, 'MYR': 21.0, 'SAR': 23.5, 'QAR': 24.0, 'NZD': 51.0,
    'CNY': 12.3,
  };

  static Set<String> _merchantTokens(String? m) {
    if (m == null) return {};
    const generic = {
      'PRIVATE', 'PVT', 'LIMITED', 'LTD', 'INDIA', 'THE', 'AND', 'COM',
      'MARKETPLACE', 'MARKE', 'TECHNOLOGIES', 'SERVICES', 'PAYMENTS',
    };
    return m
        .toUpperCase()
        .split(RegExp(r'[^A-Z0-9]+'))
        .where((w) => w.length >= 3 && !generic.contains(w))
        .toSet();
  }

  /// Same real-world payment seen from two sources (bank alert + merchant /
  /// gateway receipt, or SMS + email)? Amount must match, times must be
  /// close, card digits must not conflict, and named payees must overlap.
  /// [sameSenderDifferentMessage]: two separate alerts from the same sender
  /// are two transactions (banks send one alert per transaction).
  static bool likelySameTxn({
    required double amountA,
    required DateTime timeA,
    String? last4A,
    String? merchantA,
    required double amountB,
    required DateTime timeB,
    String? last4B,
    String? merchantB,
    bool sameSenderDifferentMessage = false,
    Duration window = const Duration(minutes: 20),
  }) {
    if (sameSenderDifferentMessage) return false;
    if ((amountA - amountB).abs() > 0.009) return false;
    if (timeA.difference(timeB).abs() > window) return false;
    if ((last4A ?? '').isNotEmpty &&
        (last4B ?? '').isNotEmpty &&
        last4A != last4B) {
      return false;
    }
    final ta = _merchantTokens(merchantA), tb = _merchantTokens(merchantB);
    if (ta.isNotEmpty && tb.isNotEmpty && ta.intersection(tb).isEmpty) {
      return false;
    }
    return true;
  }

  static String titleCase(String s) => s
      .toLowerCase()
      .split(RegExp(r'\s+'))
      .where((w) => w.isNotEmpty)
      .map((w) => w[0].toUpperCase() + w.substring(1))
      .join(' ');

  /// Short human-readable note instead of the raw email body (the raw text is
  /// kept in sourceRecord.raw). E.g. "Zepto · Axis Credit Card ••4777",
  /// "To Some Name · UPI", "Upwork · USD 17.70 · Axis Credit Card ••4777".
  static String summaryNote({
    String? merchant,
    required String direction,
    bool isP2P = false,
    String? instrument,
    String? bank,
    String? last4,
    String? fxCurrency,
    double? fxAmount,
  }) {
    final parts = <String>[];
    if ((merchant ?? '').trim().isNotEmpty) {
      final name = titleCase(merchant!.trim());
      parts.add(isP2P ? (direction == 'credit' ? 'From $name' : 'To $name') : name);
    }
    if (fxCurrency != null && fxAmount != null) {
      parts.add('$fxCurrency ${fxAmount.toStringAsFixed(2)}');
    }
    final instr = (instrument ?? '').trim();
    final bankName = (bank ?? '').trim();
    if (instr.isNotEmpty || bankName.isNotEmpty) {
      final label = [
        if (bankName.isNotEmpty) titleCase(bankName),
        if (instr.isNotEmpty && instr.toUpperCase() != 'CARD') instr,
      ].join(' ');
      final digits = (last4 ?? '').isNotEmpty ? ' ••$last4' : '';
      parts.add('$label$digits'.trim());
    }
    if (parts.isEmpty) {
      return direction == 'credit' ? 'Money received' : 'Payment';
    }
    return parts.join(' · ');
  }
}

/// Parses one Gmail message into a transaction candidate, or null when the
/// message is not a completed transaction or card-bill notice. Pure (no
/// Flutter/Firebase), so it can run in an isolate and be unit-tested.
ParsedGmailTxn? parseGmailMessage(RawGmailMessage msg) {
  String subject() => msg.headers
      .firstWhere((h) => h.name.toLowerCase() == 'subject',
          orElse: () => MessageHeaderDto('', ''))
      .value;
  final combined = '${msg.plainTextBody}\n${subject()}'.trim();
  if (combined.isEmpty) return null;

  // 1. Detect bank
  final bank = GmailPureParser.detectBank(headers: msg.headers, body: combined);

  // 2. Gates
  final emailDomain = GmailPureParser.fromDomain(msg.headers);
  final fromHdr = GmailPureParser.getHeader(msg.headers, 'from') ?? '';
  final listId = GmailPureParser.getHeader(msg.headers, 'list-id') ?? '';

  final isCardBill = filt.isLikelyCardBillNotice(combined);
  final nonTxn = GmailPureParser.nonTransactionalReason(combined);
  final billInfo = (isCardBill || nonTxn == 'statement_notice')
      ? GmailPureParser.extractCardBillInfo(combined)
      : null;

  // Statements / bill notices only ever feed bill reminders.
  if (isCardBill || nonTxn == 'statement_notice') {
    if (billInfo == null) return null;
  } else {
    if (nonTxn != null) return null;
    final looksTxn = GmailPureParser.passesTxnGate(combined,
            domain: emailDomain, bank: bank) &&
        GmailPureParser.hasStrongTxnPhrase(combined);
    if (!looksTxn) return null;
    if (filt.isLikelyNewsletter(listId, fromHdr) &&
        !GmailPureParser.hasStrongTxnPhrase(combined)) {
      return null;
    }
  }

  // 3. Extraction
  final direction = GmailPureParser.inferDirection(combined);

  final labeled = GmailPureParser.explicitAmount(combined);
  double? amountInr;
  double? fxAmount;
  String? fxCurrency;
  if (labeled != null) {
    if (labeled['currency'] == 'INR') {
      amountInr = labeled['amount'] as double;
    } else {
      fxAmount = labeled['amount'] as double;
      fxCurrency = labeled['currency'] as String;
    }
  } else {
    final fx = GmailPureParser.extractFx(combined);
    if (fx != null) {
      fxAmount = fx['amount'] as double;
      fxCurrency = fx['currency'] as String;
    } else {
      amountInr =
          GmailPureParser.extractTxnAmount(combined, direction: direction) ??
              GmailPureParser.extractAnyInr(combined);
    }
  }

  double? fxRate;
  double? amount = amountInr;
  if (amount == null && fxAmount != null) {
    fxRate = GmailPureParser.approxInrPerUnit[fxCurrency];
    // Unknown currency: keep the foreign figure (flagged, not estimated).
    amount = fxRate != null
        ? double.parse((fxAmount * fxRate).toStringAsFixed(2))
        : fxAmount;
  }

  // An explicit 0.00 (mandate set-up etc.) or no amount → not a transaction.
  if ((amount == null || amount <= 0) && billInfo == null) {
    return null;
  }

  final postBal = GmailPureParser.extractPostTxnBalance(combined);
  final detectedBankCode =
      bank.code ?? GmailPureParser.guessIssuerBankFromBody(combined);

  var instrument = GmailPureParser.inferInstrument(combined);
  final hasCardContext = GmailPureParser.hasStrongCardCue(combined);
  var cardLast4 =
      hasCardContext ? GmailPureParser.extractCardLast4(combined) : null;
  final accountLast4 = GmailPureParser.extractAccountLast4(combined);
  final network = GmailPureParser.inferCardNetwork(combined);

  final isEmi = GmailPureParser.isEmiCue(combined);

  if (accountLast4 != null && (!hasCardContext || isEmi)) {
    instrument = 'Bank Account';
    cardLast4 = null;
  }

  final metaMerchant = GmailPureParser.metaMerchant(combined);
  final paidTo = GmailPureParser.extractPaidToName(combined);
  final guessedMerchant =
      metaMerchant ?? GmailPureParser.guessMerchantSmart(combined);

  return ParsedGmailTxn(
    msgId: msg.id,
    threadId: msg.threadId,
    internalDate: msg.internalDate,
    msgDate:
        DateTime.fromMillisecondsSinceEpoch(int.tryParse(msg.internalDate) ?? 0),
    combinedBody: combined,
    emailDomain: emailDomain ?? '',
    direction: direction,
    amount: amount,
    amountFx: fxAmount,
    fxCurrency: fxCurrency,
    fxRate: fxRate,
    accountLast4: accountLast4,
    cardLast4: cardLast4,
    bankName: detectedBankCode,
    instrument: instrument,
    network: network,
    postBalance: postBal,
    merchantName: paidTo,
    guessedMerchant: guessedMerchant,
    creditCardMetadata: GmailPureParser.extractCreditCardMetadata(combined),
    upiVpa: GmailPureParser.extractUpiVpa(combined),
    fees: GmailPureParser.extractFees(combined),
    isEmiAutopay: isEmi,
    isP2P: GmailPureParser.isP2PTransfer(combined),
    passesIncomeGate: true,
    billInfo: billInfo,
  );
}
