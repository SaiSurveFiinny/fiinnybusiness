import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukan_erp/core/access.dart';
import 'package:krishidukan_erp/core/roles.dart';
import 'package:krishidukan_erp/core/tenant_permissions.dart';
import 'package:krishidukan_erp/features/subscription/subscription_repository.dart';

void main() {
  Access resolve(
      {String role = 'analyst',
      bool worklist = true,
      Map<String, bool> features = const {},
      Set<String>? sections}) {
    return Access(
        can: Capabilities.of(role),
        role: role,
        planLoaded: true,
        sub: TenantSubscription(
            status: SubStatus.active,
            planId: 'p',
            planName: 'Plan',
            screens: const {'worklist', 'pos', 'inventory'},
            features: sections),
        permissions: TenantPermissions.fromDocs({
          role: {'worklist': worklist}
        }, {
          role: features
        }));
  }

  test('A screen and its feature switches apply independently', () {
    expect(resolve(worklist: false).partners, isFalse);
    expect(
        resolve(features: {'navbar.worklist.view': false}).partners, isFalse);
    expect(
        resolve(features: {'worklist.partners.view': false}).partners, isFalse);
    expect(resolve().profiles, isTrue);
    expect(resolve(features: {'worklist.retailerProfile.view': false}).profiles,
        isFalse);
    expect(resolve(features: {'inventory.productMaster.view': false}).products,
        isFalse);
    expect(resolve(features: {'posBilling.billing.view': false}).pos, isFalse);
  });
  test('Worklist and supplier ledger respect separate plan boundaries', () {
    final access = resolve(sections: {'worklist.__excluded__'});
    expect(access.worklist, isFalse);
    expect(access.suppliers, isTrue);
    expect(resolve(role: 'admin', sections: {'worklist.__excluded__'}).worklist,
        isFalse);
  });
  test('A sales role can see assigned partners but cannot bill', () {
    final access =
        resolve(role: 'sales', features: {'worklist.invoices.create': true});
    expect(access.partners, isTrue);
    expect(access.b2b, isFalse);
    expect(access.analytics, isFalse);
  });
}
