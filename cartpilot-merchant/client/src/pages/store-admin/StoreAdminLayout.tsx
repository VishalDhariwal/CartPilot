import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  CalendarCheck,
  ScanBarcode,
  ClipboardList,
  Package,
  IndianRupee,
  Truck,
  FileSpreadsheet,
  Globe,
  Users,
  Settings,
  ExternalLink,
  LogOut,
  Sparkles,
  TrendingUp,
  Menu,
  ChevronsUpDown,
  Check,
  Wifi,
  WifiOff,
  RefreshCw,
  Lock,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  MoreHorizontal,
  X,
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
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { platformApi } from "@/lib/api/platform";
import { useOfflineSync } from "@/lib/offlineQueue";
import { getActiveStoreId, setActiveStoreId, useActiveStoreId } from "@/lib/activeStore";
import { hasRole, useStaffAuth } from "@/contexts/AuthContext";
import type { StoreRole } from "@/lib/session";
import { OrderInboxProvider, useOrderInbox } from "@/hooks/useOrderInbox";
import { NewOrderAlert } from "@/components/store-admin/NewOrderAlert";
import { ApprovalsBell } from "@/components/store-admin/ApprovalsBell";

interface StoreAdminLayoutProps {
  children: React.ReactNode;
}

const InsideAdminLayout = createContext(false);

export type NavItem = {
  label: string;
  path: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeKey?: "newOrders" | "stockAlerts" | "yesterdayUnclosed" | "onlinePaused";
  exact?: boolean;
  minRole: StoreRole;
};

export const MAIN_NAV_ITEMS: NavItem[] = [
  { label: "Today", path: "/store-admin", icon: CalendarCheck, exact: true, minRole: "staff" },
  { label: "Copilot", path: "/store-admin/ask", icon: Sparkles, minRole: "staff" },
  { label: "Sales", path: "/store-admin/sales", icon: TrendingUp, minRole: "staff" },
  { label: "Billing", path: "/store-admin/pos", icon: ScanBarcode, minRole: "staff" },
  { label: "Orders", path: "/store-admin/orders", icon: ClipboardList, badgeKey: "newOrders", minRole: "staff" },
  { label: "Stock", path: "/store-admin/stock", icon: Package, badgeKey: "stockAlerts", minRole: "staff" },
  { label: "Stock ledger", path: "/store-admin/stock-ledger", icon: FileSpreadsheet, minRole: "manager" },
];

export const SECONDARY_NAV_ITEMS: NavItem[] = [
  { label: "Purchase", path: "/store-admin/buying", icon: Truck, minRole: "manager" },
  { label: "Online shop", path: "/store-admin/online-shop", icon: Globe, badgeKey: "onlinePaused", minRole: "manager" },
  { label: "Staff", path: "/store-admin/staff", icon: Users, minRole: "manager" },
  { label: "Settings", path: "/store-admin/settings", icon: Settings, minRole: "owner" },
];

export const ALL_ADMIN_NAV_ITEMS = [...MAIN_NAV_ITEMS, ...SECONDARY_NAV_ITEMS];

const MOBILE_TABS: NavItem[] = [
  { label: "Today", path: "/store-admin", icon: CalendarCheck, exact: true, minRole: "staff" },
  { label: "Billing", path: "/store-admin/pos", icon: ScanBarcode, minRole: "staff" },
  { label: "Orders", path: "/store-admin/orders", icon: ClipboardList, badgeKey: "newOrders", minRole: "staff" },
  { label: "Copilot", path: "/store-admin/ask", icon: Sparkles, minRole: "staff" },
];

export const MORE_NAV_ITEMS: NavItem[] = [
  { label: "Stock", path: "/store-admin/stock", icon: Package, badgeKey: "stockAlerts", minRole: "staff" },
  { label: "Sales", path: "/store-admin/sales", icon: TrendingUp, minRole: "staff" },
  { label: "Stock ledger", path: "/store-admin/stock-ledger", icon: FileSpreadsheet, minRole: "manager" },
  { label: "Purchase", path: "/store-admin/buying", icon: Truck, minRole: "manager" },
  { label: "Online shop", path: "/store-admin/online-shop", icon: Globe, badgeKey: "onlinePaused", minRole: "manager" },
  { label: "Staff", path: "/store-admin/staff", icon: Users, minRole: "manager" },
  { label: "Settings", path: "/store-admin/settings", icon: Settings, minRole: "owner" },
];

function SidebarToggle({ collapsed, onClick }: { collapsed: boolean; onClick: () => void }) {
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <button
      type="button"
      onClick={onClick}
      title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      className="w-8 h-8 rounded-lg grid place-items-center text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors"
    >
      <Icon className="w-[18px] h-[18px]" />
    </button>
  );
}
export { SidebarToggle };

export function minRoleForPath(path: string): StoreRole {
  let best: NavItem | undefined;
  for (const it of ALL_ADMIN_NAV_ITEMS) {
    if ((it.exact ? path === it.path : path === it.path || path.startsWith(`${it.path}/`)) && (!best || it.path.length > best.path.length)) {
      best = it;
    }
  }
  // Backwards compatibility mappings
  if (path.startsWith("/store-admin/inventory") || path.startsWith("/store-admin/products") || path.startsWith("/store-admin/counts")) {
    return "staff";
  }
  if (path.startsWith("/store-admin/procurement")) {
    return "manager";
  }
  if (path.startsWith("/store-admin/team")) {
    return "owner";
  }
  if (path.startsWith("/store-admin/ops")) {
    return "manager";
  }
  return best?.minRole ?? "owner";
}

export function useActiveStoreRole(): StoreRole | undefined {
  const { stores } = useStaffAuth();
  const activeStoreId = useActiveStoreId();
  return stores.find((s) => s.id === activeStoreId)?.role;
}

export function RequireStoreRole({ path, children }: { path: string; children: React.ReactNode }) {
  const role = useActiveStoreRole();
  const needed = minRoleForPath(path);
  if (!role) return null;
  if (hasRole(role, needed)) return <>{children}</>;
  return (
    <div className="max-w-md mx-auto mt-16 text-center bg-white border border-slate-200 rounded-2xl p-8">
      <Lock className="w-8 h-8 text-slate-400 mx-auto" />
      <h1 className="mt-3 font-display text-xl font-extrabold text-slate-900">You don't have access to this page</h1>
      <p className="mt-1 text-sm text-slate-500">
        It needs the {needed} role for this store. Your role is {role}. Ask the store owner if you need it.
      </p>
      <Link href="/store-admin" className="inline-flex mt-5 h-10 px-4 items-center rounded-lg bg-teal-700 text-white text-sm font-semibold">
        Back to Today
      </Link>
    </div>
  );
}

function OnboardingShell({ children }: { children: React.ReactNode }) {
  const [, setLocation] = useLocation();
  const { staff: user, logout: staffLogout } = useStaffAuth();

  const logout = () => {
    staffLogout();
    setLocation("/auth");
  };

  return (
    <InsideAdminLayout.Provider value={true}>
      <div className="min-h-screen bg-slate-50 flex flex-col font-sans">
        {/* Focused Top Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between shrink-0 sticky top-0 z-30 shadow-2xs">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-xl bg-teal-800 text-white grid place-items-center font-display font-extrabold text-sm shadow-xs">
              CP
            </span>
            <div>
              <span className="font-display font-bold text-slate-900 text-base leading-tight block">
                CartPilot
              </span>
              <span className="text-[11px] text-teal-700 font-semibold uppercase tracking-wider block">
                Store Setup & Launch
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {user && (
              <span className="hidden sm:inline-flex text-xs text-slate-500 font-medium">
                Signed in as <strong className="ml-1 text-slate-800 font-semibold">{user.name || user.email}</strong>
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={logout}
              className="text-xs text-slate-500 hover:text-rose-600 gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </Button>
          </div>
        </header>

        {/* Main Onboarding Container */}
        <main className="flex-1 py-8 px-4 sm:px-6 lg:px-8 max-w-4xl mx-auto w-full">
          {children}
        </main>
      </div>
    </InsideAdminLayout.Provider>
  );
}

export default function StoreAdminLayout({ children }: StoreAdminLayoutProps) {
  const nested = useContext(InsideAdminLayout);
  if (nested) return <>{children}</>;
  const activeStoreId = useActiveStoreId();
  const [location] = useLocation();
  const isOnboarding = location.startsWith("/store-admin/onboarding");

  if (isOnboarding) {
    return <OnboardingShell>{children}</OnboardingShell>;
  }

  return (
    <OrderInboxProvider storeId={activeStoreId}>
      <AdminShell>{children}</AdminShell>
    </OrderInboxProvider>
  );
}

function AdminShell({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const activeStoreId = useActiveStoreId();
  const { staff: user, stores, refresh, logout: staffLogout } = useStaffAuth();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [collapsedPref, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("cp_sidebar_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const collapsed = collapsedPref && !mobileNavOpen;
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem("cp_sidebar_collapsed", c ? "0" : "1");
      } catch {
        /* ignore */
      }
      return !c;
    });
  const { isOnline, apiDegraded, pendingCount, failedCount, triggerSync } = useOfflineSync(activeStoreId);
  const { waitingCount } = useOrderInbox();

  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [submittingPw, setSubmittingPw] = useState(false);

  const isEnforcingNewPassword = (user as any)?.must_change_password === true;

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPw || !newPw) {
      toast.error("Please enter both current and new password");
      return;
    }
    if (newPw.length < 8) {
      toast.error("New password must be at least 8 characters long");
      return;
    }
    if (newPw !== confirmPw) {
      toast.error("New passwords do not match");
      return;
    }
    setSubmittingPw(true);
    try {
      await platformApi.changePassword({
        current_password: currentPw,
        new_password: newPw,
      });
      toast.success("Password updated successfully!");
      setChangePasswordOpen(false);
      setCurrentPw("");
      setNewPw("");
      setConfirmPw("");
      await refresh();
    } catch (err: any) {
      toast.error(err.message || "Failed to update password");
    } finally {
      setSubmittingPw(false);
    }
  };

  const handleLogoutAllDevices = async () => {
    if (!confirm("Are you sure you want to log out from all devices? You will be signed out here as well.")) return;
    try {
      await platformApi.logoutAllDevices();
      toast.success("All device sessions logged out");
      staffLogout();
    } catch (err: any) {
      toast.error(err.message || "Failed to logout all devices");
    }
  };

  const [extraCounts, setExtraCounts] = useState<{
    stockAlerts: number;
    yesterdayUnclosed: boolean;
    onlinePaused: boolean;
  }>({
    stockAlerts: 0,
    yesterdayUnclosed: false,
    onlinePaused: false,
  });

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    const saved = getActiveStoreId();
    if (saved && !stores.some((s) => s.id === saved)) {
      if (refreshedFor.current === saved) {
        if (stores.length > 0) setActiveStoreId(stores[0].id);
        else setActiveStoreId("");
        return;
      }
      refreshedFor.current = saved;
      refresh().catch(() => {});
    } else if (!saved && stores.length > 0) {
      setActiveStoreId(stores[0].id);
    }
  }, [stores, refresh]);

  const loadExtraCounts = useCallback(async () => {
    if (!activeStoreId || location.startsWith("/store-admin/onboarding")) return;
    try {
      const todayData = await platformApi.getToday(activeStoreId);
      setExtraCounts({
        stockAlerts: (todayData?.stock?.out || 0) + (todayData?.stock?.low || 0),
        yesterdayUnclosed: todayData?.yesterday_closed === false,
        onlinePaused: Boolean(todayData?.store?.online_paused),
      });
    } catch {
      // ignore
    }
  }, [activeStoreId, location]);

  useEffect(() => {
    loadExtraCounts();
    const t = setInterval(loadExtraCounts, 45000);
    return () => clearInterval(t);
  }, [loadExtraCounts, location]);

  useEffect(() => setMobileNavOpen(false), [location]);

  const activeStore = stores.find((s) => s.id === activeStoreId);
  const role = activeStore?.role;

  // Onboarding gate: For all new / future stores, require setup to be completed before using the app.
  // Stores that are not live yet (or users with no store yet) must complete onboarding first.
  useEffect(() => {
    if (!location.startsWith("/store-admin/onboarding")) {
      if (stores.length === 0) {
        setLocation("/store-admin/onboarding");
      } else if (activeStore && activeStore.status !== "live") {
        setLocation("/store-admin/onboarding");
      }
    }
  }, [stores, activeStore, location, setLocation]);

  const logout = () => {
    staffLogout();
    setLocation("/auth");
  };

  const isPosPage = location === "/store-admin/pos";
  const isAskPage = location.startsWith("/store-admin/ask");
  const currentNavLabel =
    ALL_ADMIN_NAV_ITEMS.find((it) => (it.exact ? location === it.path : location === it.path || location.startsWith(`${it.path}/`)))
      ?.label || "";
  const isMoreActive = MORE_NAV_ITEMS.some((item) =>
    item.exact ? location === item.path : location === item.path || location.startsWith(`${item.path}/`)
  );
  const moreHasBadge =
    extraCounts.stockAlerts > 0 ||
    extraCounts.yesterdayUnclosed ||
    extraCounts.onlinePaused;

  const renderBadge = (key?: string) => {
    if (key === "newOrders" && waitingCount > 0) {
      return (
        <span
          className="min-w-[20px] h-5 px-1.5 rounded-full bg-rose-600 text-white text-[11px] font-bold grid place-items-center tabular-nums animate-pulse"
          title={`${waitingCount} new orders waiting`}
        >
          {waitingCount}
        </span>
      );
    }
    if (key === "stockAlerts" && extraCounts.stockAlerts > 0) {
      return (
        <span
          className="min-w-[20px] h-5 px-1.5 rounded-full bg-slate-200 text-slate-800 text-[11px] font-semibold grid place-items-center tabular-nums"
          title={`${extraCounts.stockAlerts} stock alerts`}
        >
          {extraCounts.stockAlerts}
        </span>
      );
    }
    if (key === "yesterdayUnclosed" && extraCounts.yesterdayUnclosed) {
      return (
        <span
          className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0"
          title="Yesterday cash was not closed"
        />
      );
    }
    if (key === "onlinePaused" && extraCounts.onlinePaused) {
      return (
        <span className="text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">
          Paused
        </span>
      );
    }
    return null;
  };

  const sidebar = (
    <div className="h-full flex flex-col bg-white">
      {/* Brand & Global Controls */}
      <div
        className={`h-14 flex items-center border-b border-slate-100 shrink-0 ${
          collapsed ? "justify-center px-2" : "justify-between px-3"
        }`}
      >
        {!collapsed && (
          <Link href="/store-admin" className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-teal-700 text-white grid place-items-center font-display font-extrabold text-sm">
              CP
            </span>
            <span className="font-display font-extrabold text-[17px] tracking-tight text-slate-900">CartPilot</span>
          </Link>
        )}
        <SidebarToggle collapsed={collapsed} onClick={toggleCollapsed} />
      </div>

      {/* Navigation */}
      <nav className={`flex-1 overflow-y-auto pt-3 pb-3 space-y-4 ${collapsed ? "px-2" : "px-3"}`} aria-label="Store management">
        {/* Main group */}
        <ul className="space-y-1">
          {MAIN_NAV_ITEMS.filter((item) => hasRole(role, item.minRole)).map((item) => {
            const Icon = item.icon;
            const active = item.exact ? location === item.path : location === item.path || location.startsWith(`${item.path}/`);
            return (
              <li key={item.path}>
                <Link
                  href={item.path}
                  title={collapsed ? item.label : undefined}
                  aria-current={active ? "page" : undefined}
                  className={`relative h-9 rounded-lg flex items-center gap-2.5 text-sm transition-colors ${
                    collapsed ? "justify-center px-0" : "px-2.5"
                  } ${
                    active
                      ? "bg-teal-50 text-teal-900 font-semibold"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <Icon className={`w-[18px] h-[18px] shrink-0 ${active ? "text-teal-700" : "text-slate-400"}`} />
                  {collapsed ? (
                    renderBadge(item.badgeKey) && (
                      <span className="absolute top-1 right-1.5 w-2 h-2 rounded-full bg-rose-600" />
                    )
                  ) : (
                    <>
                      <span className="flex-1 truncate">{item.label}</span>
                      {renderBadge(item.badgeKey)}
                    </>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>

        <ul className="space-y-1 pt-3 border-t border-slate-100">
          {SECONDARY_NAV_ITEMS.filter((item) => hasRole(role, item.minRole)).map((item) => {
            const Icon = item.icon;
            const active = item.exact ? location === item.path : location === item.path || location.startsWith(`${item.path}/`);
            return (
              <li key={item.path}>
                <Link
                  href={item.path}
                  title={collapsed ? item.label : undefined}
                  aria-current={active ? "page" : undefined}
                  className={`relative h-9 rounded-lg flex items-center gap-2.5 text-sm transition-colors ${
                    collapsed ? "justify-center px-0" : "px-2.5"
                  } ${
                    active
                      ? "bg-teal-50 text-teal-900 font-semibold"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <Icon className={`w-[18px] h-[18px] shrink-0 ${active ? "text-teal-700" : "text-slate-400"}`} />
                  {collapsed ? (
                    renderBadge(item.badgeKey) && (
                      <span className="absolute top-1 right-1.5 w-2 h-2 rounded-full bg-rose-600" />
                    )
                  ) : (
                    <>
                      <span className="flex-1 truncate">{item.label}</span>
                      {renderBadge(item.badgeKey)}
                    </>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>

      </nav>

      {/* Collapsed footer: status dot + account (expands the sidebar) */}
      {collapsed && (
        <div className="border-t border-slate-100 p-2 flex flex-col items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleCollapsed}
            title={user?.name || "Account"}
            className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 grid place-items-center text-xs font-bold"
          >
            {(user?.name || user?.email || "U").slice(0, 1).toUpperCase()}
          </button>
        </div>
      )}

      {/* Footer */}
      <div className={`border-t border-slate-100 space-y-2 shrink-0 ${collapsed ? "p-2 hidden" : "p-3"}`}>
        <div className="flex items-center justify-between px-2 pt-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-2 min-w-0 flex-1 p-1.5 rounded-lg hover:bg-slate-100 text-left transition-colors"
              >
                <span className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 grid place-items-center text-xs font-bold shrink-0">
                  {(user?.name || user?.email || "U").slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-slate-900 truncate">
                    {user?.name || "Signed in"}
                  </span>
                  {user?.email && (
                    <span className="block text-[11px] text-slate-500 truncate">{user.email}</span>
                  )}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel className="text-xs">My Account</DropdownMenuLabel>
              <DropdownMenuItem
                onClick={() => setChangePasswordOpen(true)}
                className="cursor-pointer text-xs"
              >
                <Lock className="w-3.5 h-3.5 mr-2 text-slate-600" />
                Change password
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={handleLogoutAllDevices}
                className="cursor-pointer text-xs text-amber-700 focus:text-amber-700 focus:bg-amber-50"
              >
                <LogOut className="w-3.5 h-3.5 mr-2" />
                Log out all devices
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={logout}
                className="cursor-pointer text-xs text-rose-600 focus:text-rose-600 focus:bg-rose-50"
              >
                <LogOut className="w-3.5 h-3.5 mr-2" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );

  return (
    <InsideAdminLayout.Provider value={true}>
      <div className={`bg-slate-50 ${isAskPage ? "h-[100dvh] overflow-hidden flex flex-col" : "min-h-screen pb-16 md:pb-0"}`}>
        {/* Desktop Sidebar (collapsible) */}
        <aside
          className={`hidden md:block fixed inset-y-0 left-0 border-r border-slate-200 z-30 transition-[width] duration-200 ${
            collapsed ? "w-16" : "w-64"
          }`}
        >
          {sidebar}
        </aside>

        <div className={`transition-[padding] duration-200 ${collapsed ? "md:pl-16" : "md:pl-64"} ${isAskPage ? "flex-1 min-h-0 flex flex-col h-full overflow-hidden" : ""}`}>
          {/* Top navbar (all screens) */}
          <header className="shrink-0 sticky top-0 z-20 h-14 bg-white/95 backdrop-blur border-b border-slate-200 flex items-center gap-2 px-3 sm:px-4">
            <span className="font-display font-bold text-slate-900 text-[15px] truncate flex-1 min-w-0">
              {currentNavLabel || activeStore?.name || "CartPilot"}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {failedCount > 0 && (
                <Link
                  href="/store-admin/pos?failed=1"
                  title={`${failedCount} offline bill${failedCount > 1 ? "s" : ""} didn't save`}
                  className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold bg-rose-50 text-rose-800"
                >
                  <WifiOff className="w-4 h-4" />
                  <span className="hidden lg:inline">{failedCount} bill{failedCount > 1 ? "s" : ""} didn't save</span>
                </Link>
              )}
              {pendingCount > 0 ? (
                <button
                  type="button"
                  onClick={triggerSync}
                  title={`${pendingCount} offline sale${pendingCount > 1 ? "s" : ""} waiting. Sync now`}
                  className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold bg-amber-50 text-amber-900"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span className="hidden lg:inline">{pendingCount} waiting · Sync now</span>
                </button>
              ) : (
              <span
                title={!isOnline ? "Offline. Billing still works" : apiDegraded ? "Server slow (offline mode)" : "Online"}
                className={`h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs ${
                  !isOnline || apiDegraded ? "text-amber-800 bg-amber-50" : "text-emerald-700 bg-emerald-50/60"
                }`}
              >
                {!isOnline || apiDegraded ? <WifiOff className="w-4 h-4" /> : <Wifi className="w-4 h-4" />}
                <span className="hidden lg:inline">
                  {!isOnline ? "Offline. Billing still works" : apiDegraded ? "Server slow (offline mode)" : "Online"}
                </span>
              </span>
              )}
              <a
                href="/"
                target="_blank"
                rel="noreferrer"
                title="View storefront"
                className="h-8 px-2.5 rounded-lg hidden sm:flex items-center gap-1.5 text-xs text-slate-600 hover:bg-slate-100"
              >
                <ExternalLink className="w-4 h-4 text-slate-400" />
                <span className="hidden lg:inline">View storefront</span>
              </a>
              <ApprovalsBell storeId={activeStoreId} role={role} />

              {/* Store Switcher */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    title={activeStore?.name || "Choose a store"}
                    className="h-9 px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 flex items-center gap-2 text-left transition-colors shrink-0 shadow-2xs"
                  >
                    <span className="w-6 h-6 rounded-md bg-slate-900 text-white grid place-items-center font-display font-bold text-xs shrink-0">
                      {(activeStore?.name || "S").slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 max-w-[120px] sm:max-w-[160px]">
                      <span className="block text-xs font-semibold text-slate-900 truncate leading-tight">
                        {activeStore?.name || (stores.length ? "Choose a store" : "No store yet")}
                      </span>
                      <span className="block text-[10px] text-slate-500 capitalize leading-tight">
                        {activeStore?.role || "—"}
                      </span>
                    </span>
                    <ChevronsUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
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
          </header>

          {/* Global sticky new order banner (POS and Ask pages render cleanly without it) */}
          {!isPosPage && !isAskPage && <NewOrderAlert />}

          {/* Page Content (Ask uses the full flex viewport area) */}
          <main className={isAskPage ? "flex-1 min-h-0 flex flex-col overflow-hidden" : ""}>
            {isAskPage ? (
              <div key={activeStoreId} className="flex-1 min-h-0 flex flex-col overflow-hidden h-full">{children}</div>
            ) : (
              <div
                key={location.startsWith("/store-admin/onboarding") ? "onboarding" : activeStoreId}
                className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6"
              >
                {children}
              </div>
            )}
          </main>
        </div>

        {/* Phone "More" sheet: expands and displays other pages (Stock, Sales, Money, Staff, Settings, etc.) */}
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent
            side="bottom"
            className="p-0 rounded-t-3xl max-h-[85vh] bg-white border-t border-slate-200 flex flex-col overflow-hidden shadow-2xl z-50"
          >
            <div className="w-10 h-1 rounded-full bg-slate-300 mx-auto mt-2.5 mb-1 shrink-0" />
            <div className="px-5 pt-1 pb-3 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div>
                <SheetTitle className="font-display font-bold text-base text-slate-900">
                  More Pages
                </SheetTitle>
                <p className="text-xs text-slate-500 mt-0.5">
                  Store management, reports & settings
                </p>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <div className="grid grid-cols-2 gap-2.5">
                {MORE_NAV_ITEMS.filter((item) => hasRole(role, item.minRole)).map((item) => {
                  const Icon = item.icon;
                  const active = item.exact
                    ? location === item.path
                    : location === item.path || location.startsWith(`${item.path}/`);
                  return (
                    <Link
                      key={item.path}
                      href={item.path}
                      onClick={() => setMobileNavOpen(false)}
                      className={`flex items-center gap-3 p-3 rounded-2xl border transition-all active:scale-95 ${
                        active
                          ? "bg-teal-50 border-teal-200 text-teal-900 font-bold shadow-xs"
                          : "bg-slate-50/90 hover:bg-slate-100 border-slate-200/80 text-slate-800"
                      }`}
                    >
                      <div
                        className={`w-10 h-10 rounded-xl grid place-items-center shrink-0 ${
                          active
                            ? "bg-teal-700 text-white"
                            : "bg-white text-slate-700 border border-slate-200/60 shadow-2xs"
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold truncate flex items-center gap-1.5">
                          <span>{item.label}</span>
                          {renderBadge(item.badgeKey)}
                        </div>
                        <div className="text-[10px] text-slate-400 capitalize truncate">
                          {item.minRole === "owner" ? "Owner only" : item.minRole === "manager" ? "Manager" : "Staff"}
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            </div>

            {/* User footer in bottom sheet */}
            <div className="border-t border-slate-100 p-3 bg-slate-50/80 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 grid place-items-center text-xs font-bold shrink-0">
                  {(user?.name || user?.email || "U").slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <span className="block text-xs font-semibold text-slate-900 truncate">
                    {user?.name || "Staff"}
                  </span>
                  <span className="block text-[10px] text-slate-500 capitalize leading-tight">
                    {role || "staff"}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  logout();
                }}
                className="h-8 px-3 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign out</span>
              </button>
            </div>
          </SheetContent>
        </Sheet>

        {/* Mobile bottom tabs: Today · Billing · Orders · Copilot · More */}
        <nav
          className="md:hidden fixed bottom-0 inset-x-0 h-14 bg-white border-t border-slate-200 flex items-center justify-around z-40 px-1 shadow-lg"
          aria-label="Mobile navigation"
        >
          {MOBILE_TABS.map((item) => {
            const Icon = item.icon;
            const active = item.exact ? location === item.path : location === item.path || location.startsWith(`${item.path}/`);
            return (
              <Link
                key={item.path}
                href={item.path}
                className={`relative flex flex-col items-center justify-center flex-1 h-full py-1 text-[10px] font-medium transition-colors ${
                  active ? "text-teal-700 font-bold" : "text-slate-500 hover:text-slate-900"
                }`}
              >
                <Icon className="w-5 h-5 mb-0.5" />
                <span>{item.label}</span>
                {item.badgeKey === "newOrders" && waitingCount > 0 && (
                  <span className="absolute top-1 right-[calc(50%-18px)] min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-bold grid place-items-center">
                    {waitingCount}
                  </span>
                )}
              </Link>
            );
          })}

          {/* More Tab */}
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="More store pages"
            className={`relative flex flex-col items-center justify-center flex-1 h-full py-1 text-[10px] font-medium transition-colors cursor-pointer ${
              isMoreActive || mobileNavOpen ? "text-teal-700 font-bold" : "text-slate-500 hover:text-slate-900"
            }`}
          >
            <MoreHorizontal className="w-5 h-5 mb-0.5" />
            <span>More</span>
            {moreHasBadge && (
              <span className="absolute top-1.5 right-[calc(50%-14px)] w-2 h-2 rounded-full bg-rose-600" />
            )}
          </button>
        </nav>

        {/* Change Password Dialog (Enforced when must_change_password is true) */}
        <Dialog
          open={isEnforcingNewPassword || changePasswordOpen}
          onOpenChange={(open) => {
            // Cannot close if enforcing password
            if (!isEnforcingNewPassword) {
              setChangePasswordOpen(open);
              if (!open) {
                setCurrentPw("");
                setNewPw("");
                setConfirmPw("");
              }
            }
          }}
        >
          <DialogContent
            className="sm:max-w-md"
            onPointerDownOutside={(e) => {
              if (isEnforcingNewPassword) e.preventDefault();
            }}
            onEscapeKeyDown={(e) => {
              if (isEnforcingNewPassword) e.preventDefault();
            }}
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Lock className="w-5 h-5 text-teal-700" />
                {isEnforcingNewPassword ? "Set Your New Password" : "Change Password"}
              </DialogTitle>
              <DialogDescription>
                {isEnforcingNewPassword
                  ? "Your account was issued a temporary password. For safety, you must set your new permanent password before proceeding."
                  : "Enter your current password and your new secure password (at least 8 characters)."}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleChangePassword} className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-700">
                  {isEnforcingNewPassword ? "Temporary Password" : "Current Password"}
                </Label>
                <Input
                  type="password"
                  placeholder="Enter current password..."
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  className="h-9 text-xs"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-700">New Password (min 8 chars)</Label>
                <Input
                  type="password"
                  placeholder="Create new password..."
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  className="h-9 text-xs"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-700">Confirm New Password</Label>
                <Input
                  type="password"
                  placeholder="Re-enter new password..."
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  className="h-9 text-xs"
                  required
                />
              </div>

              <DialogFooter className="gap-2 sm:gap-0 pt-2">
                {!isEnforcingNewPassword && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setChangePasswordOpen(false)}
                    disabled={submittingPw}
                    className="h-9 text-xs"
                  >
                    Cancel
                  </Button>
                )}
                <Button
                  type="submit"
                  disabled={submittingPw || !currentPw || !newPw || !confirmPw}
                  className="h-9 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white"
                >
                  {submittingPw ? "Saving..." : "Save New Password"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </InsideAdminLayout.Provider>
  );
}
