import type { AppScreen } from '../contexts/AuthContext';
import { PERMISSION_MODULES, collectSectionActions, type FeaturePermissionMap } from './featurePermissions';

// A navbar grant opens its parent screen. Shared screens never imply a
// sibling navbar grant (e.g. Supplier Ledger and Worklist).
const screens: Partial<Record<string, AppScreen>> = {
    dashboard: 'dashboard', b2cDashboard: 'b2c_dashboard', analytics: 'analytics',
    worklist: 'worklist', supplierLedger: 'worklist', reports: 'analytics',
    pos: 'pos', inventory: 'inventory', barcode: 'inventory', expenses: 'expenses',
};
const moduleNav: Record<string, string> = {
    worklist: 'worklist', reports: 'reports', supplierLedger: 'supplierLedger',
    posBilling: 'pos', inventory: 'inventory',
};
const initialViews: Record<string, string> = {
    worklist: 'worklist.partners.view', reports: 'reports.stock.view',
    pos: 'posBilling.billing.view', inventory: 'inventory.productMaster.view',
    supplierLedger: 'supplierLedger.suppliers.view',
};
const actions = new Set(PERMISSION_MODULES.flatMap(m => m.sections.flatMap(collectSectionActions)).map(a => a.id));

export function navForFeature(id: string) {
    const [module, section] = id.split('.');
    return module === 'navbar' ? section : moduleNav[module];
}

export function screenForFeature(id: string) {
    return screens[navForFeature(id)];
}

export function featureChanges(current: FeaturePermissionMap, ids: string[], enabled: boolean,
    allowed: (id: string) => boolean = () => true) {
    const patch: FeaturePermissionMap = {};
    for (const id of ids) {
        if (enabled && !allowed(id)) continue;
        patch[id] = enabled;
        if (!enabled) continue;
        const nav = navForFeature(id);
        if (nav) patch[`navbar.${nav}.view`] = true;
        if (id.startsWith('navbar.')) {
            const first = initialViews[nav];
            if (first) {
                const module = first.split('.')[0];
                const tabs = [...actions].filter(key => key.startsWith(module + '.') &&
                    key !== 'worklist.retailerProfile.view' && key.split('.').length === 3 &&
                    key.endsWith('.view') && allowed(key));
                if (!tabs.some(key => patch[key] ?? current[key]) && tabs.length) patch[tabs[0]] = true;
            }
            continue;
        }
        const parts = id.split('.');
        for (let depth = 2; depth < parts.length; depth++) {
            const view = parts.slice(0, depth).join('.') + '.view';
            if (actions.has(view)) patch[view] = true;
        }
        if (id.startsWith('worklist.retailerProfile.')) patch['worklist.partners.view'] = true;
    }
    return patch;
}

export function grantsForScreen(screen: string, current: FeaturePermissionMap, allowed?: (id: string) => boolean) {
    const nav = Object.keys(screens).find(key => screens[key] === screen);
    return nav ? featureChanges(current, [`navbar.${nav}.view`], true, allowed) : {};
}

export function requiredScreens(updates: FeaturePermissionMap) {
    const result: Partial<Record<AppScreen, true>> = {};
    for (const [id, enabled] of Object.entries(updates)) {
        const key = screenForFeature(id);
        if (enabled && key) result[key] = true;
    }
    return result;
}

export function missingParents(id: string, current: FeaturePermissionMap) {
    if (!current[id]) return [];
    return Object.keys(featureChanges(current, [id], true)).filter(key => !current[key]);
}
