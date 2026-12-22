import { describe, expect, it } from 'vitest';
import {
    dateKeysBetween, haversineKm, istDateKey, mapsRouteUrl, monthKeysBetween, pathDistanceKm,
} from './fieldSalesService';
import { buildPlanEntitlement, derivePlanEditorState, isFeatureGroupAllowed, navFeatureGroupForPath } from '../utils/subscriptionCatalog';
import type { PlanEntitlements } from '../utils/subscriptionPlans';

const ent = (features: string[] | null): PlanEntitlements => ({
    planId: 'p', status: 'active', hasSubscription: true, screens: new Set(['worklist']),
    features: features ? new Set(features) : null, modules: null, defaultLandingPath: null,
} as PlanEntitlements);

describe('Field Sales is a paid add-on', () => {
    it('is off unless the plan carries its on-marker', () => {
        expect(isFeatureGroupAllowed('fieldSales', ent(null))).toBe(false);
        expect(isFeatureGroupAllowed('fieldSales', ent(['worklist.partners']))).toBe(false);
        expect(isFeatureGroupAllowed('fieldSales', ent(['fieldSales.__on__']))).toBe(true);
    });
    it('gates both of its routes', () => {
        expect(navFeatureGroupForPath('/field-sales')).toBe('fieldSales');
        expect(navFeatureGroupForPath('/sales-team')).toBe('fieldSales');
        expect(navFeatureGroupForPath('/sales-targets')).toBeNull();
    });
    it('round-trips through the Super Admin plan editor', () => {
        const built = buildPlanEntitlement({ enabledKeys: new Set(['worklist', 'fieldSales']), includedSections: new Set() });
        expect(built.features).toContain('fieldSales.__on__');
        expect(derivePlanEditorState(built.screens, built.features).enabledKeys.has('fieldSales')).toBe(true);
        const off = buildPlanEntitlement({ enabledKeys: new Set(['worklist']), includedSections: new Set() });
        expect(off.features).not.toContain('fieldSales.__on__');
    });
    it('leaves Team Performance behaviour unchanged', () => {
        expect(isFeatureGroupAllowed('teamPerformance', ent(null))).toBe(false);
        expect(isFeatureGroupAllowed('teamPerformance', ent(['teamPerformance.__on__']))).toBe(true);
        expect(isFeatureGroupAllowed('worklist', ent(null))).toBe(true);
    });
});

describe('IST dates', () => {
    it('uses the IST calendar day', () => {
        // 20:00 UTC on 21 Dec is 01:30 IST on 22 Dec.
        expect(istDateKey(new Date('2026-12-21T20:00:00Z'))).toBe('2026-12-22');
        expect(istDateKey(new Date('2026-12-21T18:00:00Z'))).toBe('2026-12-21');
    });
    it('lists days and months in a range', () => {
        expect(dateKeysBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
        expect(monthKeysBetween('2026-11-20', '2027-01-05')).toEqual(['2026-11', '2026-12', '2027-01']);
        expect(monthKeysBetween('2026-12-01', '2026-12-22')).toEqual(['2026-12']);
    });
});

describe('route distance', () => {
    const nashik = { lat: 19.9975, lng: 73.7898 };
    const pune = { lat: 18.5204, lng: 73.8567 };
    it('measures straight-line km', () => {
        expect(Math.round(haversineKm(nashik, pune))).toBe(164);
    });
    it('ignores GPS jitter under 30 m', () => {
        const jitter = { lat: nashik.lat + 0.0001, lng: nashik.lng };
        expect(pathDistanceKm([nashik, jitter, nashik])).toBe(0);
    });
    it('builds a Maps link only when there are points', () => {
        expect(mapsRouteUrl([])).toBeNull();
        expect(mapsRouteUrl([nashik, pune])).toContain('google.com/maps/dir/');
    });
});
