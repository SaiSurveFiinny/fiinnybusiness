/**
 * The top navbar's items and the rule for which of them a user sees. Shared by
 * HorizontalNavbar and the header's page search, so both always agree.
 */
import {
  Home, BarChart3, Layers, ReceiptText, Activity, FileText, ClipboardList,
  Package, Calculator, Target, Receipt, HelpCircle, Settings, TrendingUp,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import type { AppScreen } from '../contexts/AuthContext';
import { useFeaturePermissions } from './useFeaturePermissions';
import { navFeatureGroupForPath, isFeatureGroupAllowed } from '../utils/subscriptionCatalog';

export type NavItem = { path: string; label: string; icon: React.ReactNode; screenKey: AppScreen; exact?: boolean };

// ── Main business nav ─────────────────────────────────────────────────────────
// NOTE: Customers, Order History, Khata (Udhari) and B2B GST Invoice were removed
// from the horizontal navbar — they remain reachable via their own routes / the
// POS sub-navigation. Their routes and functionality are untouched.
export const PRIORITY_NAV: NavItem[] = [
  { path: '/reports',         label: 'Reports',           icon: <FileText size={15} />,      screenKey: 'analytics' },
  { path: '/dashboard',       label: 'B2B Dashboard',   icon: <Home size={15} />,          screenKey: 'dashboard' },
  { path: '/b2c-dashboard',   label: 'B2C Dashboard',   icon: <BarChart3 size={15} />,     screenKey: 'b2c_dashboard' },
  { path: '/analytics',       label: 'Analytics',        icon: <Layers size={15} />,        screenKey: 'analytics' },
  { path: '/worklist',        label: 'Worklist',          icon: <ReceiptText size={15} />,   screenKey: 'worklist' },
  { path: '/pos',             label: 'POS Billing',       icon: <Calculator size={15} />,    screenKey: 'pos' },
  { path: '/admin',           label: 'Admin',             icon: <Settings size={15} />,      screenKey: 'admin' },
  { path: '/supplier-ledger', label: 'Supplier Ledger',  icon: <ClipboardList size={15} />, screenKey: 'worklist' },
  { path: '/inventory',       label: 'Inventory',         icon: <Package size={15} />,       screenKey: 'inventory' },
  { path: '/team-performance', label: 'Team Performance', icon: <TrendingUp size={15} />,   screenKey: 'admin' },
  { path: '/sales-targets',   label: 'Sales Targets',    icon: <Target size={15} />,        screenKey: 'worklist' },
  { path: '/expenses',        label: 'Expenses',          icon: <Receipt size={15} />,       screenKey: 'expenses' },
  { path: '/barcode',         label: 'Barcode Labels',   icon: <Activity size={15} />,      screenKey: 'inventory' },
  { path: '/help',            label: 'Help Center',       icon: <HelpCircle size={15} />,    screenKey: 'settings' },
];

// Feature-permission id per navbar tab (Super Admin → Feature Permissions → Main
// Navbar). Only the tabs exposed in that matrix appear here; the rest are always
// governed solely by module-level role permissions.
const NAV_PERM: Record<string, string> = {
  '/dashboard':       'navbar.dashboard.view',
  '/b2c-dashboard':   'navbar.b2cDashboard.view',
  '/analytics':       'navbar.analytics.view',
  '/worklist':        'navbar.worklist.view',
  '/pos':             'navbar.pos.view',
  '/supplier-ledger': 'navbar.supplierLedger.view',
  '/inventory':       'navbar.inventory.view',
  '/team-performance': 'navbar.teamPerformance.view',
  '/reports':         'navbar.reports.view',
  '/expenses':        'navbar.expenses.view',
  '/barcode':         'navbar.barcode.view',
  '/help':            'navbar.help.view',
};

// Admin sub-tabs are no longer separate routes — they render in-page at
// /admin#<tab> (see AdminHubPage). The navbar keeps a single "Admin" entry.

// Sales keeps its own minimal workspace nav (distinct from the owner navbar).
const SALES_NAV_PATHS = ['/sales-targets', '/worklist', '/help'];

/** Returns the check HorizontalNavbar applies to each of its items. */
export function usePriorityNavFilter(): (item: NavItem) => boolean {
  const { userRole, permissions, hasPlanScreen, planEntitlements } = useAuth();
  const can = useFeaturePermissions();

  // Subscription gate — a nav item is visible only if the tenant's plan includes
  // the module (screen) and its feature group (for screen-sharing/screenless ones).
  const planAllowsNav = (path: string, screenKey: AppScreen): boolean => {
    if (!hasPlanScreen(screenKey)) return false;
    const grp = navFeatureGroupForPath(path);
    return !grp || isFeatureGroupAllowed(grp, planEntitlements);
  };

  const isOwner = userRole === 'admin' || userRole === 'analyst';
  const isSalesUser = userRole === 'sales';

  return (item: NavItem): boolean => {
    if (!isOwner && !isSalesUser) return false;
    if (!userRole || !permissions) return false;

    // Subscription gate first — hidden if the tenant's plan excludes this module
    // (or its feature group). Applies to every role, mirrors the route + drawer.
    if (!planAllowsNav(item.path, item.screenKey)) return false;

    // Sales keeps its own minimal workspace nav.
    if (isSalesUser) return SALES_NAV_PATHS.includes(item.path);

    // Admin tab has no Main Navbar Feature Matrix toggle — it is governed solely
    // by the module-level 'admin' role permission, so it stays admin-only.
    if (item.path === '/admin') return !!permissions[userRole]?.admin;

    // Owner roles (admin + analyst): navbar visibility is driven SOLELY by the
    // centralized Main Navbar Feature Matrix — no hardcoded per-role list and no
    // module-permission dependency. Admin bypasses the feature check via
    // useFeaturePermissions (always full access). Any nav item not present in the
    // matrix (e.g. the sales-only /sales-targets) never appears in the owner nav.
    const perm = NAV_PERM[item.path];
    if (!perm) return false;
    return can(perm);
  };
}
