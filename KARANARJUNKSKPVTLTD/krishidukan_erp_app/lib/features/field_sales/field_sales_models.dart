import 'dart:math' as math;

import 'package:cloud_firestore/cloud_firestore.dart';

/// Field sales data, mirroring src/services/fieldSalesService.ts field for
/// field — the web and this app read and write the same documents.

const fsSessions = 'salesDaySessions';
const fsVisits = 'salesVisits';
const fsLeads = 'salesLeads';
const fsAttendance = 'salesAttendance';
const fsExpenses = 'salesExpenses';

// ── IST dates ───────────────────────────────────────────────────────────────
const _istOffset = Duration(hours: 5, minutes: 30);

/// 'YYYY-MM-DD' of the IST calendar day containing [d] (default now).
String istDateKey([DateTime? d]) => (d ?? DateTime.now())
    .toUtc()
    .add(_istOffset)
    .toIso8601String()
    .substring(0, 10);

String istDaysAgo(int days) =>
    istDateKey(DateTime.now().subtract(Duration(days: days)));

String istMonthStart() => '${istDateKey().substring(0, 8)}01';

/// Every date key from [from] to [to] inclusive.
List<String> dateKeysBetween(String from, String to) {
  final out = <String>[];
  var cur = DateTime.parse('${from}T00:00:00Z');
  final end = DateTime.parse('${to}T00:00:00Z');
  while (!cur.isAfter(end) && out.length < 400) {
    out.add(cur.toIso8601String().substring(0, 10));
    cur = cur.add(const Duration(days: 1));
  }
  return out;
}

/// Every 'YYYY-MM' touched by [from]..[to] (at most 24 — Firestore `whereIn`
/// accepts 30).
List<String> monthKeysBetween(String from, String to) {
  final out = <String>[];
  var y = int.parse(from.substring(0, 4));
  var m = int.parse(from.substring(5, 7));
  final end = to.substring(0, 7);
  while (out.length < 24) {
    final key = '$y-${m.toString().padLeft(2, '0')}';
    out.add(key);
    if (key.compareTo(end) >= 0) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

String fmtDateKey(String key) {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec'
  ];
  final d = DateTime.parse('${key}T00:00:00Z');
  return '${d.day} ${months[d.month - 1]}';
}

/// Clock time in IST, e.g. "09:42".
String fmtIstTime(DateTime? t) {
  if (t == null) return '—';
  final ist = t.toUtc().add(_istOffset);
  return '${ist.hour.toString().padLeft(2, '0')}:${ist.minute.toString().padLeft(2, '0')}';
}

// ── Location ────────────────────────────────────────────────────────────────
class GeoFix {
  const GeoFix(this.lat, this.lng, [this.accuracy]);
  final double lat;
  final double lng;
  final int? accuracy;

  Map<String, dynamic> toMap() =>
      {'lat': lat, 'lng': lng, 'accuracy': accuracy};

  static GeoFix? fromMap(Object? v) {
    if (v is! Map) return null;
    final lat = v['lat'], lng = v['lng'];
    if (lat is! num || lng is! num) return null;
    final acc = v['accuracy'];
    return GeoFix(
        lat.toDouble(), lng.toDouble(), acc is num ? acc.round() : null);
  }
}

class PathPoint {
  const PathPoint(this.lat, this.lng, this.at);
  final double lat;
  final double lng;
  final int at; // epoch ms
}

double haversineKm(double lat1, double lng1, double lat2, double lng2) {
  const r = 6371.0;
  double rad(double x) => x * math.pi / 180;
  final dLat = rad(lat2 - lat1);
  final dLng = rad(lng2 - lng1);
  final h = math.pow(math.sin(dLat / 2), 2) +
      math.cos(rad(lat1)) *
          math.cos(rad(lat2)) *
          math.pow(math.sin(dLng / 2), 2);
  return 2 * r * math.asin(math.min(1, math.sqrt(h)));
}

/// Straight-line km along the points; steps under 30 m are GPS jitter.
double pathDistanceKm(List<PathPoint> pts) {
  var total = 0.0;
  for (var i = 1; i < pts.length; i++) {
    final step =
        haversineKm(pts[i - 1].lat, pts[i - 1].lng, pts[i].lat, pts[i].lng);
    if (step >= 0.03) total += step;
  }
  return (total * 10).round() / 10;
}

/// Google Maps directions through the day's points (Maps accepts at most 9 waypoints).
Uri? mapsRouteUri(List<PathPoint> pts) {
  if (pts.isEmpty) return null;
  String f(PathPoint p) =>
      '${p.lat.toStringAsFixed(6)},${p.lng.toStringAsFixed(6)}';
  if (pts.length == 1) {
    return Uri.https(
        'www.google.com', '/maps/search/', {'api': '1', 'query': f(pts.first)});
  }
  final middle = pts.sublist(1, pts.length - 1);
  final step = math.max(1, (middle.length / 9).ceil());
  final waypoints =
      [for (var i = 0; i < middle.length; i += step) middle[i]].take(9);
  return Uri.https('www.google.com', '/maps/dir/', {
    'api': '1',
    'origin': f(pts.first),
    'destination': f(pts.last),
    'travelmode': 'driving',
    if (waypoints.isNotEmpty) 'waypoints': waypoints.map(f).join('|'),
  });
}

DateTime? _ts(Object? v) => v is Timestamp ? v.toDate() : null;
String _s(Object? v) => v is String ? v : '';
double? _n(Object? v) => v is num ? v.toDouble() : null;

// ── Records ─────────────────────────────────────────────────────────────────
class DaySession {
  DaySession.fromDoc(this.id, Map<String, dynamic> d)
      : repId = _s(d['salesExecutiveId']),
        repName = _s(d['salesExecutiveName']),
        dateKey = _s(d['dateKey']),
        isOpen = d['status'] == 'open',
        startedAt = _ts(d['startedAt']),
        endedAt = _ts(d['endedAt']),
        startLocation = GeoFix.fromMap(d['startLocation']),
        endLocation = GeoFix.fromMap(d['endLocation']),
        trackPoints = [
          for (final p in (d['trackPoints'] as List? ?? const []))
            if (p is Map && p['lat'] is num && p['lng'] is num)
              PathPoint(
                  (p['lat'] as num).toDouble(),
                  (p['lng'] as num).toDouble(),
                  p['at'] is num ? (p['at'] as num).toInt() : 0),
        ],
        distanceKm = _n(d['distanceKm']),
        visitCount = (d['visitCount'] as num?)?.toInt() ?? 0;

  final String id;
  final String repId;
  final String repName;
  final String dateKey;
  final bool isOpen;
  final DateTime? startedAt;
  final DateTime? endedAt;
  final GeoFix? startLocation;
  final GeoFix? endLocation;
  final List<PathPoint> trackPoints;
  final double? distanceKm;
  final int visitCount;

  /// Start, tracked points and visits, then end (sessionPath on web).
  ///
  /// logVisit stores a visit's fix twice: on the visit (server clock) and as a
  /// route point (phone clock). Only the route point is used, so a wrong phone
  /// clock cannot make the same leg count twice. Start and end stay outermost.
  List<PathPoint> path(List<SalesVisit> visits, {GeoFix? endFix}) {
    final tracked = {for (final p in trackPoints) (p.lat, p.lng)};
    final route = <PathPoint>[
      ...trackPoints,
      for (final v in visits)
        if (v.location != null &&
            v.sessionId == id &&
            !tracked.contains((v.location!.lat, v.location!.lng)))
          PathPoint(v.location!.lat, v.location!.lng,
              v.visitedAt?.millisecondsSinceEpoch ?? 0),
    ]..sort((a, b) => a.at.compareTo(b.at));
    final end = endFix ?? endLocation;
    return [
      if (startLocation != null)
        PathPoint(startLocation!.lat, startLocation!.lng,
            startedAt?.millisecondsSinceEpoch ?? 0),
      ...route,
      if (end != null)
        PathPoint(
            end.lat, end.lng, endedAt?.millisecondsSinceEpoch ?? 1 << 52),
    ];
  }
}

const visitPurposes = {
  'new_pitch': 'New pitch',
  'follow_up': 'Follow-up',
  'order': 'Order booking',
  'collection': 'Payment collection',
  'complaint': 'Complaint / service',
  'other': 'Other',
};

const leadStatuses = {
  'new': 'New',
  'interested': 'Interested',
  'negotiating': 'Negotiating',
  'won': 'Won',
  'lost': 'Lost',
  'not_interested': 'Not interested',
};

const attendanceStatuses = {
  'present': 'Present',
  'half_day': 'Half day',
  'leave': 'Leave',
  'week_off': 'Week off',
  'holiday': 'Holiday',
};

const expenseCategories = {
  'travel': 'Travel',
  'fuel': 'Fuel',
  'food': 'Food',
  'lodging': 'Lodging',
  'toll': 'Toll / parking',
  'mobile': 'Mobile / internet',
  'other': 'Other',
};

class SalesVisit {
  SalesVisit.fromDoc(this.id, Map<String, dynamic> d)
      : repId = _s(d['salesExecutiveId']),
        repName = _s(d['salesExecutiveName']),
        sessionId = d['sessionId'] is String ? d['sessionId'] as String : null,
        dateKey = _s(d['dateKey']),
        isLead = d['partyType'] == 'lead',
        partyId = d['partyId'] is String ? d['partyId'] as String : null,
        partyName = _s(d['partyName']),
        purpose = _s(d['purpose']),
        leadStatus =
            d['leadStatus'] is String ? d['leadStatus'] as String : null,
        orderValue = _n(d['orderValue']),
        collectedAmount = _n(d['collectedAmount']),
        notes = _s(d['notes']),
        followUpDate =
            d['followUpDate'] is String ? d['followUpDate'] as String : null,
        location = GeoFix.fromMap(d['location']),
        visitedAt = _ts(d['visitedAt']);

  final String id;
  final String repId;
  final String repName;
  final String? sessionId;
  final String dateKey;
  final bool isLead;
  final String? partyId;
  final String partyName;
  final String purpose;
  final String? leadStatus;
  final double? orderValue;
  final double? collectedAmount;
  final String notes;
  final String? followUpDate;
  final GeoFix? location;
  final DateTime? visitedAt;
}

class SalesLead {
  SalesLead.fromDoc(this.id, Map<String, dynamic> d)
      : repId = _s(d['salesExecutiveId']),
        repName = _s(d['salesExecutiveName']),
        name = _s(d['name']),
        contactPerson = _s(d['contactPerson']),
        phone = _s(d['phone']),
        area = _s(d['area']),
        status = leadStatuses.containsKey(d['status'])
            ? d['status'] as String
            : 'new',
        notes = _s(d['notes']),
        active = d['active'] != false;

  final String id;
  final String repId;
  final String repName;
  final String name;
  final String contactPerson;
  final String phone;
  final String area;
  final String status;
  final String notes;
  final bool active;

  bool get isOpen =>
      active && !const {'won', 'lost', 'not_interested'}.contains(status);
}

class SalesAttendance {
  SalesAttendance.fromDoc(this.id, Map<String, dynamic> d)
      : repId = _s(d['salesExecutiveId']),
        repName = _s(d['salesExecutiveName']),
        dateKey = _s(d['dateKey']),
        status = _s(d['status']),
        note = _s(d['note']);

  final String id;
  final String repId;
  final String repName;
  final String dateKey;
  final String status;
  final String note;
}

class SalesExpense {
  SalesExpense.fromDoc(this.id, Map<String, dynamic> d)
      : repId = _s(d['salesExecutiveId']),
        repName = _s(d['salesExecutiveName']),
        dateKey = _s(d['dateKey']),
        category = _s(d['category']),
        amount = _n(d['amount']) ?? 0,
        note = _s(d['note']),
        status = _s(d['status']),
        reviewNote =
            d['reviewNote'] is String ? d['reviewNote'] as String : null;

  final String id;
  final String repId;
  final String repName;
  final String dateKey;
  final String category;
  final double amount;
  final String note;
  final String status;
  final String? reviewNote;
}

class Rep {
  const Rep(this.uid, this.name);
  final String uid;
  final String name;
}
