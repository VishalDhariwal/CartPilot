import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  LayoutDashboard,
  ScanBarcode,
  ClipboardList,
  Package,
  Layers,
  ListChecks,
  Truck,
  Bot,
  Settings,
  Wand2,
  ExternalLink,
  LogOut,
  Menu,
  ChevronsUpDown,
  Check,
  Wifi,
  WifiOff,
  RefreshCw,
  Users,
  Lock,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { platformApi } from "@/lib/api/platform";
import { useOfflineSync } from "@/lib/offlineQueue";
import { getActiveStoreId, setActiveStoreId, useActiveStoreId } from "@/lib/activeStore";
import { hasRole, useStaffAuth } from "@/contexts/AuthContext";
import type { StoreRole } from "@/lib/session";

interface StoreAdminLayoutProps {
  children: React.ReactNode;
}

// Pages still wrap themselves in <StoreAdminLayout>; the router also wraps all admin pages in one
// persistent layout. This flag makes the inner wrapper a pass-through, so the sidebar never remounts.
const InsideAdminLayout = createContext(false);

type NavItem = {
  label: string;
  path: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeKey?: "newOrders" | "pendingActions";
  exact?: boolean;
  /** Lowest role that can open this page (matches the API's role checks). */
  minRole: StoreRole;
};

const NAV_GROUPS: Array<{ title?: string; items: NavItem[] }> = [
  { items: [{ label: "Overview", path: "/store-admin", icon: LayoutDashboard, exact: true, minRole: "staff" }] },
  {
    title: "Sell",
    items: [
      { label: "Billing counter", path: "/store-admin/pos", icon: ScanBarcode, minRole: "staff" },
      { label: "Online orders", path: "/store-admin/orders", icon: ClipboardList, badgeKey: "newOrders", minRole: "staff" },
    ],
  },
  {
    title: "Stock",
    items: [
      { label: "Products & prices", path: "/store-admin/products", icon: Package, minRole: "manager" },
      { label: "Inventory", path: "/store-admin/inventory", icon: Layers, minRole: "staff" },
      { label: "Stock counts", path: "/store-admin/counts", icon: ListChecks, minRole: "staff" },
      { label: "Purchasing", path: "/store-admin/procurement", icon: Truck, minRole: "staff" },
    ],
  },
  {
    title: "Automation",
    items: [{ label: "Ops assistant", path: "/store-admin/ops", icon: Bot, badgeKey: "pendingActions", minRole: "manager" }],
  },
  {
    title: "Store",
    items: [
      { label: "Settings", path: "/store-admin/settings", icon: Settings, minRole: "manager" },
      { label: "Team", path: "/store-admin/team", icon: Users, minRole: "owner" },
      { label: "Setup wizard", path: "/store-admin/onboarding", icon: Wand2, minRole: "manager" },
    ],
  },
];

/** Minimum role per admin path, used by the sidebar and by <RequireStoreRole>. */
export function minRoleForPath(path: string): StoreRole {
  let best: NavItem | undefined;
  for (const g of NAV_GROUPS)
    for (const it of g.items)
      if ((it.exact ? path === it.path : path === it.path || path.startsWith(`${it.path}/`)) && (!best || it.path.length > best.path.length))
        best = it;
  return best?.minRole ?? "owner";
}

/** The signed-in person's role in the store they're currently managing. */
export function useActiveStoreRole(): StoreRole | undefined {
  const { stores } = useStaffAuth();
  const activeStoreId = useActiveStoreId();
  return stores.find((s) => s.id === activeStoreId)?.role;
}

/** Shows a clear "no access" panel instead of a page the person's role can't use (the API enforces it too). */
export function RequireStoreRole({ path, children }: { path: string; children: React.ReactNode }) {
  const role = useActiveStoreRole();
  const needed = minRoleForPath(path);
  if (!role) return null; // stores still loading
  if (hasRole(role, needed)) return <>{children}</>;
  return (
    <div className="max-w-md mx-auto mt-16 text-center bg-white border border-slate-200 rounded-2xl p-8">
      <Lock className="w-8 h-8 text-slate-400 mx-auto" />
      <h1 className="mt-3 font-display text-xl font-extrabold text-slate-900">You don't have access to this page</h1>
      <p className="mt-1 text-sm text-slate-500">
        It needs the {needed} role for this store. Your role is {role}. Ask the store owner if you need it.
      </p>
      <Link href="/store-admin" className="inline-flex mt-5 h-10 px-4 items-center rounded-lg bg-teal-700 text-white text-sm font-semibold">
        Back to overview
      </Link>
    </div>
  );
}

// Orders a person needs to start working on right now.
const NEW_ORDER_STATUSES = ["CONFIRMED", "RESERVED"];

export default function StoreAdminLayout({ children }: StoreAdminLayoutProps) {
  const nested = useContext(InsideAdminLayout);
  if (nested) return <>{children}</>;
  return <AdminShell>{children}</AdminShell>;
}

function AdminShell({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const activeStoreId = useActiveStoreId();
  const { staff: user, stores, refresh, logout: staffLogout } = useStaffAuth();
  const [counts, setCounts] = useState<{ newOrders: number; pendingActions: number }>({ newOrders: 0, pendingActions: 0 });
  const [mobileOpen, setMobileOpen] = useState(false);
  const { isOnline, pendingCount, failedCount, triggerSync } = useOfflineSync(activeStoreId);

  // Re-read stores and roles on entry (access may have changed since the last login).
  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  // Keep the active store valid: a store created in the setup wizard -> reload the list;
  // a store this person can no longer access -> fall back to the first one they can.
  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    const saved = getActiveStoreId();
    if (saved && !stores.some((s) => s.id === saved)) {
      if (refreshedFor.current === saved) {
        // Already re-checked: this store isn't accessible, so switch to one that is.
        if (stores.length > 0) setActiveStoreId(stores[0].id);
        return;
      }
      refreshedFor.current = saved;
      refresh().catch(() => {});
    } else if (!saved && stores.length > 0) {
      setActiveStoreId(stores[0].id);
    }
  }, [stores, refresh]);

  // Sidebar badges: real counts from the orders board and the ops inbox.
  const refreshCounts = useCallback(() => {
    if (!activeStoreId) return;
    Promise.allSettled([platformApi.getStoreOrders(activeStoreId), platformApi.getOpsHealth(activeStoreId)]).then(
      ([ordersRes, healthRes]) => {
        const orders = ordersRes.status === "fulfilled" ? ordersRes.value?.orders || [] : [];
        const newOrders = orders.filter((o: any) => NEW_ORDER_STATUSES.includes(o.status)).length;
        const pendingActions =
          healthRes.status === "fulfilled" ? Number(healthRes.value?.pending_actions_count || 0) : 0;
        setCounts({ newOrders, pendingActions });
      }
    );
  }, [activeStoreId]);

  useEffect(() => {
    refreshCounts();
    const t = setInterval(refreshCounts, 60000);
    return () => clearInterval(t);
  }, [refreshCounts, location]);

  useEffect(() => setMobileOpen(false), [location]);

  const activeStore = stores.find((s) => s.id === activeStoreId);
  const role = activeStore?.role;

  const logout = () => {
    staffLogout();
    setLocation("/auth");
  };

  const sidebar = (
    <div className="h-full flex flex-col bg-white">
      {/* Brand */}
      <div className="h-14 px-4 flex items-center gap-2 border-b border-slate-100 shrink-0">
        <span className="w-8 h-8 rounded-lg bg-teal-700 text-white grid place-items-center font-display font-extrabold text-sm">
          CP
        </span>
        <span className="font-display font-extrabold text-[17px] tracking-tight text-slate-900">CartPilot</span>
        <span className="ml-1 text-xs text-slate-500">for stores</span>
      </div>

      {/* Store switcher */}
      <div className="p-3 shrink-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="w-full flex items-center gap-2.5 p-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-left transition-colors"
            >
              <span className="w-9 h-9 rounded-lg bg-slate-900 text-white grid place-items-center font-display font-extrabold shrink-0">
                {(activeStore?.name || "S").slice(0, 1).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-slate-900 truncate">
                  {activeStore?.name || (stores.length ? "Choose a store" : "No store yet")}
                </span>
                <span className="block text-xs text-slate-500 capitalize">{activeStore?.role || "—"}</span>
              </span>
              <ChevronsUpDown className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-60">
            <DropdownMenuLabel className="text-xs text-slate-500 font-normal">Switch store</DropdownMenuLabel>
            {stores.map((s) => (
              <DropdownMenuItem key={s.id} onClick={() => setActiveStoreId(s.id)} className="cursor-pointer">
                <span className="flex-1 min-w-0">
                  <span className="block truncate">{s.name}</span>
                  <span className="block text-xs text-slate-500 capitalize">{s.role}</span>
                </span>
                {s.id === activeStoreId && <Check className="w-4 h-4 text-teal-700" />}
              </DropdownMenuItem>
            ))}
            {hasRole(role, "owner") && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setLocation("/store-admin/onboarding?new=1")} className="cursor-pointer">
                  Add another store
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 pb-3 space-y-4" aria-label="Store management">
        {NAV_GROUPS.filter((g) => g.items.some((it) => hasRole(role, it.minRole))).map((group, gi) => (
          <div key={gi}>
            {group.title && <p className="px-2 pb-1 text-xs font-semibold text-slate-400">{group.title}</p>}
            <ul className="space-y-0.5">
              {group.items.filter((item) => hasRole(role, item.minRole)).map((item) => {
                const Icon = item.icon;
                const active = item.exact
                  ? location === item.path
                  : location === item.path || location.startsWith(`${item.path}/`);
                const badge = item.badgeKey ? counts[item.badgeKey] : 0;
                return (
                  <li key={item.path}>
                    <Link
                      href={item.path}
                      aria-current={active ? "page" : undefined}
                      className={`h-9 px-2.5 rounded-lg flex items-center gap-2.5 text-sm transition-colors ${
                        active
                          ? "bg-teal-50 text-teal-900 font-semibold"
                          : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      }`}
                    >
                      <Icon className={`w-[18px] h-[18px] shrink-0 ${active ? "text-teal-700" : "text-slate-400"}`} />
                      <span className="flex-1 truncate">{item.label}</span>
                      {badge > 0 && (
                        <span
                          className="min-w-[20px] h-5 px-1.5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-bold grid place-items-center tabular-nums"
                          title={item.badgeKey === "newOrders" ? `${badge} new orders to start` : `${badge} proposals waiting for approval`}
                        >
                          {badge}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Footer: sync status, storefront, account */}
      <div className="border-t border-slate-100 p-3 space-y-2 shrink-0">
        {failedCount > 0 && (
          <a
            href="/store-admin/pos?failed=1"
            className="w-full h-9 px-2.5 rounded-lg bg-rose-50 text-rose-800 text-xs font-semibold flex items-center gap-2"
          >
            <WifiOff className="w-4 h-4" />
            {failedCount} offline bill{failedCount > 1 ? "s" : ""} didn't save. Fix now
          </a>
        )}
        {pendingCount > 0 ? (
          <button
            type="button"
            onClick={triggerSync}
            className="w-full h-9 px-2.5 rounded-lg bg-amber-50 text-amber-900 text-xs font-semibold flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            {pendingCount} offline sale{pendingCount > 1 ? "s" : ""} waiting. Sync now
          </button>
        ) : (
          <div className={`h-8 px-2.5 flex items-center gap-2 text-xs ${isOnline ? "text-emerald-700" : "text-amber-700"}`}>
            {isOnline ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
            {isOnline ? "Online, all sales synced" : "Offline. Billing still works"}
          </div>
        )}
        <a
          href="/"
          target="_blank"
          rel="noreferrer"
          className="h-9 px-2.5 rounded-lg flex items-center gap-2.5 text-sm text-slate-600 hover:bg-slate-100"
        >
          <ExternalLink className="w-[18px] h-[18px] text-slate-400" />
          View storefront
        </a>
        <div className="flex items-center gap-2.5 px-2.5 pt-1">
          <span className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 grid place-items-center text-xs font-bold shrink-0">
            {(user?.name || user?.email || "U").slice(0, 1).toUpperCase()}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-slate-900 truncate">{user?.name || "Signed in"}</span>
            {user?.email && <span className="block text-xs text-slate-500 truncate">{user.email}</span>}
          </span>
          <button
            type="button"
            onClick={logout}
            className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
            aria-label="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <InsideAdminLayout.Provider value={true}>
      <div className="min-h-screen bg-slate-50">
        {/* Desktop sidebar */}
        <aside className="hidden lg:block fixed inset-y-0 left-0 w-64 border-r border-slate-200 z-30">{sidebar}</aside>

        {/* Mobile top bar + drawer */}
        <div className="lg:hidden sticky top-0 z-30 h-14 bg-white border-b border-slate-200 flex items-center gap-3 px-3">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="p-2 rounded-lg hover:bg-slate-100"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <span className="font-semibold text-slate-900 truncate">{activeStore?.name || "CartPilot for stores"}</span>
          {counts.newOrders > 0 && (
            <Link href="/store-admin/orders" className="ml-auto text-xs font-semibold bg-amber-400 text-slate-950 rounded-full px-2.5 py-1">
              {counts.newOrders} new order{counts.newOrders > 1 ? "s" : ""}
            </Link>
          )}
        </div>
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="left" className="p-0 w-72">
            <SheetTitle className="sr-only">Store menu</SheetTitle>
            {sidebar}
          </SheetContent>
        </Sheet>

        {/* Page: remounts when the store changes so every page loads the new store's data */}
        <main className="lg:pl-64">
          <div
            key={location.startsWith("/store-admin/onboarding") ? "onboarding" : activeStoreId}
            className="max-w-7xl mx-auto px-4 lg:px-8 py-5 lg:py-8"
          >
            {children}
          </div>
        </main>
      </div>
    </InsideAdminLayout.Provider>
  );
}
