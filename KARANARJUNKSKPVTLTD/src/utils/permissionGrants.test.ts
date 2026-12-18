import { expect, it } from 'vitest';
import { featureChanges, grantsForScreen, requiredScreens, missingParents } from './permissionGrants';

it('grants the path to a nested Worklist permission without unrelated actions', () => {
    const changes = featureChanges({}, ['worklist.retailerProfile.payments.edit'], true);
    expect(changes).toEqual({
        'navbar.worklist.view': true, 'worklist.partners.view': true,
        'worklist.retailerProfile.view': true, 'worklist.retailerProfile.payments.view': true,
        'worklist.retailerProfile.payments.edit': true,
    });
    expect(requiredScreens(changes)).toEqual({ worklist: true });
});

it('avoids granting sibling modules, write actions or admin access', () => {
    expect(grantsForScreen('worklist', {})).toEqual({'navbar.worklist.view': true, 'worklist.partners.view': true});
    expect(grantsForScreen('worklist', {'worklist.invoices.view': true})).toEqual({'navbar.worklist.view': true});
    expect(requiredScreens({'navbar.teamPerformance.view': true})).toEqual({});
    expect(requiredScreens({'navbar.supplierLedger.view': true})).toEqual({ worklist: true });
    expect(requiredScreens({'navbar.b2cDashboard.view': true})).toEqual({ b2c_dashboard: true });
    expect(requiredScreens({'reports.gst.view': true})).toEqual({ analytics: true });
});

it('supports individual and bulk grants and only revokes selected keys', () => {
    const ids = ['inventory.productMaster.csv.upload','inventory.productMaster.csv.template'];
    expect(featureChanges({}, ids, true)).toMatchObject({'navbar.inventory.view':true, 'inventory.productMaster.view':true});
    expect(featureChanges({}, ids, false)).toEqual(Object.fromEntries(ids.map(id => [id,false])));
    expect(requiredScreens(featureChanges({}, ids, false))).toEqual({});
});

it('finds prerequisites when a legacy profile permission is checked on its own', () => {
    const id = 'worklist.retailerProfile.payments.view';
    expect(missingParents(id, { [id]: true }).sort()).toEqual([
        'navbar.worklist.view', 'worklist.partners.view', 'worklist.retailerProfile.view',
    ]);
    expect(missingParents(id, featureChanges({}, [id], true))).toEqual([]);
});

it('selects an available Worklist tab when the plan excludes Partners', () => {
    const patch = grantsForScreen('worklist', { 'worklist.retailerProfile.view': true },
        key => !key.startsWith('worklist.partners.'));
    expect(patch).toEqual({ 'navbar.worklist.view': true, 'worklist.invoices.view': true });
    expect(grantsForScreen('worklist', {}, () => false)).toEqual({});
});
