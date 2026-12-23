import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukan_erp/app/navigation.dart';
import 'package:krishidukan_erp/core/access.dart';
import 'package:krishidukan_erp/core/roles.dart';
import 'package:krishidukan_erp/core/tenant_permissions.dart';
import 'package:krishidukan_erp/features/field_sales/field_sales_models.dart';
import 'package:krishidukan_erp/features/subscription/subscription_repository.dart';

void main() {
  Access resolve({required String role, Set<String>? features, SubStatus status = SubStatus.active}) => Access(
        can: Capabilities.of(role),
        role: role,
        planLoaded: true,
        sub: TenantSubscription(
          status: status,
          planId: 'p',
          planName: 'Plan',
          screens: const {'worklist', 'pos', 'inventory', 'analytics'},
          features: features,
        ),
        permissions: TenantPermissions.fromDocs({
          role: {'worklist': true, 'inventory': true, 'analytics': true}
        }, {
          role: {}
        }),
      );

  const addon = {'fieldSales.__on__'};

  group('Field Sales is a paid add-on', () {
    test('off unless the plan carries the add-on', () {
      expect(resolve(role: 'sales').fieldSales, isFalse);
      expect(resolve(role: 'admin').salesTeam, isFalse);
      expect(resolve(role: 'sales', features: {'worklist.partners'}).fieldSales, isFalse);
      expect(resolve(role: 'sales', features: addon).fieldSales, isTrue);
      expect(resolve(role: 'admin', features: addon).salesTeam, isTrue);
      expect(resolve(role: 'analyst', features: addon).salesTeam, isTrue);
    });

    test('a lapsed subscription turns it off', () {
      expect(resolve(role: 'sales', features: addon, status: SubStatus.suspended).fieldSales, isFalse);
      expect(resolve(role: 'sales', features: addon, status: SubStatus.pastDue).fieldSales, isTrue);
    });

    test('each role gets only its own side', () {
      expect(resolve(role: 'sales', features: addon).salesTeam, isFalse);
      expect(resolve(role: 'admin', features: addon).fieldSales, isFalse);
      expect(resolve(role: 'shopkeeper', features: addon).fieldSales, isFalse);
      expect(resolve(role: 'shopkeeper', features: addon).salesTeam, isFalse);
    });

    test('a rep opens on Field Sales; the owner finds Sales Team in the menu', () {
      final rep = resolve(role: 'sales', features: addon);
      expect(stackTabsFor(rep).first, AppTab.field);
      expect(barTabsFor(rep).first, AppTab.field);

      final owner = resolve(role: 'admin', features: addon);
      expect(tabsFor(owner), contains(AppTab.team));
      expect(barTabsFor(owner), isNot(contains(AppTab.team)));
      expect(tabsFor(owner), isNot(contains(AppTab.field)));

      expect(tabsFor(resolve(role: 'sales')), isNot(contains(AppTab.field)));
      expect(tabsFor(resolve(role: 'admin')), isNot(contains(AppTab.team)));
    });
  });

  group('IST dates', () {
    test('uses the IST calendar day', () {
      expect(istDateKey(DateTime.utc(2026, 12, 21, 20)), '2026-12-22');
      expect(istDateKey(DateTime.utc(2026, 12, 21, 18)), '2026-12-21');
    });
    test('ranges match the web', () {
      expect(dateKeysBetween('2026-12-30', '2027-01-02'),
          ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
      expect(monthKeysBetween('2026-11-20', '2027-01-05'), ['2026-11', '2026-12', '2027-01']);
      expect(monthKeysBetween('2026-12-01', '2026-12-22'), ['2026-12']);
    });
  });

  group('route distance', () {
    test('measures straight-line km and drops GPS jitter', () {
      expect(haversineKm(19.9975, 73.7898, 18.5204, 73.8567).round(), 164);
      const a = PathPoint(19.9975, 73.7898, 0);
      const b = PathPoint(19.9976, 73.7898, 1);
      expect(pathDistanceKm([a, b, a]), 0);
    });
    test('counts each leg once even when the phone clock is slow', () {
      final start = DateTime.utc(2026, 12, 22, 4);
      const lats = [19.9, 19.8, 19.7];
      Timestamp at(int i) =>
          Timestamp.fromDate(start.add(Duration(minutes: 30 * i)));
      final session = DaySession.fromDoc('s', {
        'status': 'open',
        'startedAt': at(0),
        'startLocation': {'lat': 20.0, 'lng': 73.7},
        'trackPoints': [
          for (var i = 0; i < 3; i++)
            {
              'lat': lats[i],
              'lng': 73.7,
              'at': at(i).millisecondsSinceEpoch - 3600000
            },
        ],
      });
      final visits = [
        for (var i = 0; i < 3; i++)
          SalesVisit.fromDoc('v$i', {
            'sessionId': 's',
            'location': {'lat': lats[i], 'lng': 73.7},
            'visitedAt': at(i),
          }),
      ];
      expect(session.path(visits).map((p) => p.lat), [20.0, ...lats]);
    });
    test('Maps link only with points', () {
      expect(mapsRouteUri([]), isNull);
      expect(mapsRouteUri(const [PathPoint(1, 2, 0), PathPoint(3, 4, 1)]).toString(), contains('/maps/dir/'));
    });
  });
}
