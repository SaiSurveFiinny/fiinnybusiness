import { describe, expect, it } from 'vitest';
import {
    dateKeysBetween, haversineKm, istDateKey, mapsRouteUrl, monthKeysBetween, pathDistanceKm, sessionPath,
    unendedSessions, type DaySession, type SalesVisit,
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
    it('sends Maps no more than the 9 waypoints it accepts', () => {
        for (const n of [11, 12, 21, 60]) {
            const url = mapsRouteUrl(Array.from({ length: n }, (_, i) => ({ lat: 19 + i / 100, lng: 73 })))!;
            expect(new URL(url).searchParams.get('waypoints')!.split('|').length).toBeLessThanOrEqual(9);
        }
    });
    it('counts each leg once even when the phone clock is an hour slow', () => {
        const at = (ms: number) => ({ toMillis: () => ms }) as never;
        const HOUR = 3_600_000, T = 1_800_000_000_000;
        const a = { lat: 19.9, lng: 73.7 }, b = { lat: 19.8, lng: 73.7 }, c = { lat: 19.7, lng: 73.7 };
        const session = {
            id: 's', startLocation: { ...nashik, accuracy: 5 }, startedAt: at(T), endLocation: null,
            trackPoints: [a, b, c].map((p, i) => ({ ...p, at: T + i * HOUR / 2 - HOUR })),
        } as unknown as DaySession;
        const visits = [a, b, c].map((p, i) => ({
            sessionId: 's', location: { ...p, accuracy: 5 }, visitedAt: at(T + i * HOUR / 2),
        })) as unknown as SalesVisit[];
        const path = sessionPath(session, visits);
        expect(path.map(p => p.lat)).toEqual([nashik.lat, a.lat, b.lat, c.lat]);
        expect(pathDistanceKm(path)).toBe(pathDistanceKm([nashik, a, b, c]));
    });
    it('finds earlier days that were never ended, but not today', () => {
        const day = (id: string, dateKey: string, status: string) => ({ id, dateKey, status }) as DaySession;
        expect(unendedSessions([day('t', '2026-12-22', 'open'), day('y', '2026-12-21', 'open'), day('c', '2026-12-20', 'closed')], '2026-12-22')
            .map(s => s.id)).toEqual(['y']);
    });
});
