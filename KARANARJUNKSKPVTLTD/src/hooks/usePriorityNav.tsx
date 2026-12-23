import { NAV_PERM } from '../utils/navPermissions';
/**
 * The top navbar's items and the rule for which of them a user sees. Shared by
 * HorizontalNavbar and the header's page search, so both always agree.
 */
import {
  Home, BarChart3, Layers, ReceiptText, Activity, FileText, ClipboardList,
  Package, Calculator, Target, Receipt, HelpCircle, Settings, TrendingUp, MapPin, Users,
} from 'lucide-react';
import i18n from '../i18n';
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
  // Field Sales add-on: plan-gated by the fieldSales feature group (NAV_FEATURE_GROUP),
  // like the drawer links and the routes. Labels resolve at render time (see below).
  { path: '/field-sales',     label: 'fieldSales.nav.fieldSales', icon: <MapPin size={15} />, screenKey: 'worklist' },
  { path: '/sales-team',      label: 'fieldSales.nav.salesTeam',  icon: <Users size={15} />,  screenKey: 'worklist' },
  { path: '/expenses',        label: 'Expenses',          icon: <Receipt size={15} />,       screenKey: 'expenses' },
  { path: '/barcode',         label: 'Barcode Labels',   icon: <Activity size={15} />,      screenKey: 'inventory' },
  { path: '/help',            label: 'Help Center',       icon: <HelpCircle size={15} />,    screenKey: 'settings' },
];

// Feature-permission id per navbar tab (Super Admin → Feature Permissions → Main
// Navbar). Only the tabs exposed in that matrix appear here; the rest are always
// governed solely by module-level role permissions.
const SALES_NAV_PATHS = ['/field-sales', '/sales-targets', '/worklist', '/help'];

// Field Sales tabs are governed by the add-on and the role alone (as in the drawer),
// not by the Worklist screen toggle they borrow as screenKey.
const ADDON_PATHS = ['/field-sales', '/sales-team'];

/** Translated label for a nav item; items whose label is an i18n key resolve here. */
export function navLabel(item: NavItem): string {
  return item.label.includes('.') ? i18n.t(item.label) : item.label;
}

/** Returns the check HorizontalNavbar applies to each of its items. */
export function usePriorityNavFilter(): (item: NavItem) => boolean {
  const { userRole, customRoles, permissions, hasPlanScreen, planEntitlements } = useAuth();
  const can = useFeaturePermissions();

  // Subscription gate — a nav item is visible only if the tenant's plan includes
  // the module (screen) and its feature group (for screen-sharing/screenless ones).
  const planAllowsNav = (path: string, screenKey: AppScreen): boolean => {
    if (!['/team-performance', '/help', ...ADDON_PATHS].includes(path) && !hasPlanScreen(screenKey)) return false;
    const grp = navFeatureGroupForPath(path);
    return !grp || isFeatureGroupAllowed(grp, planEntitlements);
  };

  const isOwner = userRole === 'admin' || userRole === 'analyst' || userRole === 'shopkeeper' || customRoles.some(r => r.id === userRole);
  const isSalesUser = userRole === 'sales';

  return (item: NavItem): boolean => {
    if (!isOwner && !isSalesUser) return false;
    if (!userRole || !permissions) return false;

    // Subscription gate first — hidden if the tenant's plan excludes this module
    // (or its feature group). Applies to every role, mirrors the route + drawer.
    if (!planAllowsNav(item.path, item.screenKey)) return false;

    if (isSalesUser && !SALES_NAV_PATHS.includes(item.path)) return false;
    if (item.path === '/field-sales') return isSalesUser;
    if (item.path === '/sales-team') return userRole === 'admin' || userRole === 'analyst';
    if (userRole !== 'admin' && !['/team-performance', '/help'].includes(item.path)
        && !permissions[userRole]?.[item.screenKey]) return false;
    if (item.path === '/admin') return true;
    if (item.path === '/sales-targets') return isSalesUser;
    return !!NAV_PERM[item.path] && can(NAV_PERM[item.path]);
  };
}
