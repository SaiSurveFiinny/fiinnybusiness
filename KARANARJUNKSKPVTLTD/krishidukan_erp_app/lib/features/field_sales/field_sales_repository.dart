import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import '../../core/tenant_path.dart';
import '../auth/auth_repository.dart';
import 'field_sales_models.dart';

/// Reads and writes the field-sales collections for the signed-in user's
/// tenant. firestore.rules let a rep touch only their own documents (every
/// rep query below filters salesExecutiveId == uid, or the rules reject it)
/// and let the tenant's admins/analysts see the whole team.
///
/// Queries use only equality / whereIn filters (salesExecutiveId, monthKey),
/// served by Firestore's automatic indexes — the same shape as the web.
class FieldSalesRepository {
  FieldSalesRepository(this._db, this._user);

  final FirebaseFirestore _db;
  final AppUser _user;

  String get uid => _user.uid;
  String get _name => _user.name.isNotEmpty
      ? _user.name
      : (_user.email.isNotEmpty ? _user.email : 'Sales');

  CollectionReference<Map<String, dynamic>> _col(String name) =>
      tenantCollection(_db, _user.tenantId, name);

  Stream<List<T>> _watch<T>(Query<Map<String, dynamic>> q,
          T Function(String id, Map<String, dynamic> d) parse) =>
      q.snapshots().map((s) => [for (final d in s.docs) parse(d.id, d.data())]);

  /// Rows with dateKey in [from]..[to], newest first.
  Stream<List<T>> _dated<T>(String coll, String from, String to, String? repId,
      T Function(String, Map<String, dynamic>) parse, String Function(T) key) {
    Query<Map<String, dynamic>> q = _col(coll);
    if (repId != null) q = q.where('salesExecutiveId', isEqualTo: repId);
    q = q.where('monthKey', whereIn: monthKeysBetween(from, to));
    return _watch(q, parse).map((rows) {
      final out = rows
          .where(
              (r) => key(r).compareTo(from) >= 0 && key(r).compareTo(to) <= 0)
          .toList()
        ..sort((a, b) => key(b).compareTo(key(a)));
      return out;
    });
  }

  // ── Streams (repId null = whole team; managers only) ──────────────────────
  Stream<List<DaySession>> sessions(String from, String to, String? repId) =>
      _dated(fsSessions, from, to, repId, DaySession.fromDoc, (r) => r.dateKey);
  Stream<List<SalesVisit>> visits(String from, String to, String? repId) =>
      _dated(fsVisits, from, to, repId, SalesVisit.fromDoc, (r) => r.dateKey);
  Stream<List<SalesAttendance>> attendance(
          String from, String to, String? repId) =>
      _dated(fsAttendance, from, to, repId, SalesAttendance.fromDoc,
          (r) => r.dateKey);
  Stream<List<SalesExpense>> expenses(String from, String to, String? repId) =>
      _dated(
          fsExpenses, from, to, repId, SalesExpense.fromDoc, (r) => r.dateKey);

  Stream<List<SalesLead>> leads(String? repId) {
    Query<Map<String, dynamic>> q = _col(fsLeads);
    if (repId != null) q = q.where('salesExecutiveId', isEqualTo: repId);
    return _watch(q, SalesLead.fromDoc).map((rows) => rows
      ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase())));
  }

  /// Sales users of this tenant.
  Future<List<Rep>> reps() async {
    final s = await _db
        .collection('users')
        .where('tenantId', isEqualTo: _user.tenantId)
        .where('role', isEqualTo: 'sales')
        .get();
    final out = [
      for (final d in s.docs)
        Rep(
            d.id,
            [
              d.data()['name'],
              d.data()['displayName'],
              d.data()['username'],
              d.data()['email']
            ]
                .whereType<String>()
                .firstWhere((v) => v.isNotEmpty, orElse: () => d.id))
    ]..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
    return out;
  }

  // ── Rep actions ───────────────────────────────────────────────────────────
  Future<void> startDay(GeoFix? fix) async {
    final day = istDateKey();
    final batch = _db.batch();
    batch.set(_col(fsSessions).doc(), {
      'salesExecutiveId': uid,
      'salesExecutiveName': _name,
      'dateKey': day,
      'monthKey': day.substring(0, 7),
      'status': 'open',
      'startedAt': FieldValue.serverTimestamp(),
      'startLocation': fix?.toMap(),
      'trackPoints': <Object>[],
      'visitCount': 0,
      'distanceKm': null,
    });
    batch.set(
      _col(fsAttendance).doc('${uid}_$day'),
      {
        'salesExecutiveId': uid,
        'salesExecutiveName': _name,
        'dateKey': day,
        'monthKey': day.substring(0, 7),
        'status': 'present',
        'note': '',
        'updatedAt': FieldValue.serverTimestamp(),
      },
      SetOptions(merge: true),
    );
    await batch.commit();
  }

  Future<void> addTrackPoint(String sessionId, GeoFix fix) =>
      _col(fsSessions).doc(sessionId).update({
        'trackPoints': FieldValue.arrayUnion([
          {
            'lat': fix.lat,
            'lng': fix.lng,
            'at': DateTime.now().millisecondsSinceEpoch
          }
        ]),
      });

  /// Close an earlier day that was never ended. The real end time and place are
  /// unknown, so both stay empty (closeForgottenDay on web).
  Future<void> closeForgottenDay(DaySession s, List<SalesVisit> visits) =>
      _col(fsSessions).doc(s.id).update({
        'status': 'closed',
        'endedAt': null,
        'endLocation': null,
        'distanceKm': pathDistanceKm(s.path(visits)),
      });

  Future<double> endDay(
      DaySession s, List<SalesVisit> visits, GeoFix? fix) async {
    final km = pathDistanceKm(s.path(visits, endFix: fix));
    await _col(fsSessions).doc(s.id).update({
      'status': 'closed',
      'endedAt': FieldValue.serverTimestamp(),
      'endLocation': fix?.toMap(),
      'distanceKm': km,
    });
    return km;
  }

  Future<void> logVisit({
    required DaySession? session,
    required bool isLead,
    required String partyId,
    required String partyName,
    required String purpose,
    String? leadStatus,
    double? orderValue,
    double? collectedAmount,
    String notes = '',
    String? followUpDate,
    GeoFix? fix,
  }) async {
    final day = istDateKey();
    final batch = _db.batch();
    batch.set(_col(fsVisits).doc(), {
      'salesExecutiveId': uid,
      'salesExecutiveName': _name,
      'sessionId': session?.id,
      'dateKey': day,
      'monthKey': day.substring(0, 7),
      'partyType': isLead ? 'lead' : 'customer',
      'partyId': partyId,
      'partyName': partyName.trim(),
      'purpose': purpose,
      'leadStatus': isLead ? leadStatus : null,
      'orderValue': orderValue,
      'collectedAmount': collectedAmount,
      'notes': notes.trim(),
      'followUpDate': followUpDate,
      'location': fix?.toMap(),
      'visitedAt': FieldValue.serverTimestamp(),
    });
    if (session != null && session.isOpen) {
      batch.update(_col(fsSessions).doc(session.id), {
        'visitCount': FieldValue.increment(1),
        if (fix != null)
          'trackPoints': FieldValue.arrayUnion([
            {
              'lat': fix.lat,
              'lng': fix.lng,
              'at': DateTime.now().millisecondsSinceEpoch
            }
          ]),
      });
    }
    if (isLead) {
      batch.update(_col(fsLeads).doc(partyId), {
        if (leadStatus != null) 'status': leadStatus,
        'lastVisitAt': FieldValue.serverTimestamp(),
        'updatedAt': FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }

  Future<void> createLead({
    required String name,
    String contactPerson = '',
    String phone = '',
    String area = '',
    String status = 'new',
    String notes = '',
    GeoFix? fix,
  }) =>
      _col(fsLeads).add({
        'salesExecutiveId': uid,
        'salesExecutiveName': _name,
        'name': name.trim(),
        'contactPerson': contactPerson.trim(),
        'phone': phone.trim(),
        'area': area.trim(),
        'status': status,
        'notes': notes.trim(),
        'active': true,
        'location': fix?.toMap(),
        'createdAt': FieldValue.serverTimestamp(),
        'updatedAt': FieldValue.serverTimestamp(),
      });

  Future<void> updateLead(String id, Map<String, Object?> changes) =>
      _col(fsLeads)
          .doc(id)
          .update({...changes, 'updatedAt': FieldValue.serverTimestamp()});

  /// Manager: hand a lead to another rep of the same business.
  Future<void> reassignLead(String id, Rep to) => _col(fsLeads).doc(id).update({
        'salesExecutiveId': to.uid,
        'salesExecutiveName': to.name,
        'updatedAt': FieldValue.serverTimestamp(),
      });

  /// Mark own attendance, or (manager) correct a rep's.
  Future<void> markAttendance(
          String repId, String repName, String day, String status) =>
      _col(fsAttendance).doc('${repId}_$day').set({
        'salesExecutiveId': repId,
        'salesExecutiveName': repName,
        'dateKey': day,
        'monthKey': day.substring(0, 7),
        'status': status,
        'note': '',
        'updatedAt': FieldValue.serverTimestamp(),
      }, SetOptions(merge: true));

  Future<void> fileExpense(
          String day, String category, double amount, String note) =>
      _col(fsExpenses).add({
        'salesExecutiveId': uid,
        'salesExecutiveName': _name,
        'dateKey': day,
        'monthKey': day.substring(0, 7),
        'category': category,
        'amount': amount,
        'note': note.trim(),
        'status': 'pending',
        'createdAt': FieldValue.serverTimestamp(),
      });

  Future<void> deleteExpense(String id) => _col(fsExpenses).doc(id).delete();

  /// Manager: approve or reject a claim.
  Future<void> reviewExpense(String id, bool approve, [String note = '']) =>
      _col(fsExpenses).doc(id).update({
        'status': approve ? 'approved' : 'rejected',
        'reviewedBy': uid,
        'reviewedAt': FieldValue.serverTimestamp(),
        'reviewNote': note.trim().isEmpty ? null : note.trim(),
      });
}

/// One GPS fix, or null when location is off, denied or slow. Field work never
/// blocks on GPS: a visit without a fix is still a visit.
Future<GeoFix?> currentFix(
    {Duration timeout = const Duration(seconds: 12)}) async {
  try {
    if (!await Geolocator.isLocationServiceEnabled()) return null;
    var perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied) {
      perm = await Geolocator.requestPermission();
    }
    if (perm == LocationPermission.denied ||
        perm == LocationPermission.deniedForever) {
      return null;
    }
    final p = await Geolocator.getCurrentPosition(
      locationSettings:
          LocationSettings(accuracy: LocationAccuracy.high, timeLimit: timeout),
    );
    return GeoFix(p.latitude, p.longitude,
        p.accuracy.isFinite ? p.accuracy.round() : null);
  } catch (_) {
    return null;
  }
}

final fieldSalesRepositoryProvider = Provider<FieldSalesRepository?>((ref) {
  final user = ref.watch(appUserProvider).valueOrNull;
  if (user == null || user.tenantId.isEmpty) return null;
  return FieldSalesRepository(ref.watch(firestoreProvider), user);
});

/// (from, to, repId). For a rep, repId is always their own uid.
typedef FsRange = (String, String, String?);

final fsSessionsProvider = StreamProvider.autoDispose
    .family<List<DaySession>, FsRange>((ref, r) =>
        ref.watch(fieldSalesRepositoryProvider)?.sessions(r.$1, r.$2, r.$3) ??
        Stream.value(const []));
final fsVisitsProvider = StreamProvider.autoDispose
    .family<List<SalesVisit>, FsRange>((ref, r) =>
        ref.watch(fieldSalesRepositoryProvider)?.visits(r.$1, r.$2, r.$3) ??
        Stream.value(const []));
final fsAttendanceProvider = StreamProvider.autoDispose
    .family<List<SalesAttendance>, FsRange>((ref, r) =>
        ref.watch(fieldSalesRepositoryProvider)?.attendance(r.$1, r.$2, r.$3) ??
        Stream.value(const []));
final fsExpensesProvider = StreamProvider.autoDispose
    .family<List<SalesExpense>, FsRange>((ref, r) =>
        ref.watch(fieldSalesRepositoryProvider)?.expenses(r.$1, r.$2, r.$3) ??
        Stream.value(const []));
final fsLeadsProvider = StreamProvider.autoDispose
    .family<List<SalesLead>, String?>((ref, repId) =>
        ref.watch(fieldSalesRepositoryProvider)?.leads(repId) ??
        Stream.value(const []));
final fsRepsProvider = FutureProvider.autoDispose<List<Rep>>((ref) async =>
    await ref.watch(fieldSalesRepositoryProvider)?.reps() ?? const []);
