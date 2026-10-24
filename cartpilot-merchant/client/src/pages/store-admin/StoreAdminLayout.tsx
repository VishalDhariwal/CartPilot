import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  CalendarCheck,
  ScanBarcode,
  ClipboardList,
  Package,
  IndianRupee,
  Truck,
  Globe,
  Users,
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
  Lock,
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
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
import { AskSheet } from "@/components/store-admin/AskSheet";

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
  { label: "Billing", path: "/store-admin/pos", icon: ScanBarcode, minRole: "staff" },
  { label: "Orders", path: "/store-admin/orders", icon: ClipboardList, badgeKey: "newOrders", minRole: "staff" },
  { label: "Stock", path: "/store-admin/stock", icon: Package, badgeKey: "stockAlerts", minRole: "staff" },
  { label: "Money", path: "/store-admin/money", icon: IndianRupee, badgeKey: "yesterdayUnclosed", minRole: "manager" },
];

export const MORE_NAV_ITEMS: NavItem[] = [
  { label: "Buying", path: "/store-admin/buying", icon: Truck, minRole: "manager" },
  { label: "Online shop", path: "/store-admin/online-shop", icon: Globe, badgeKey: "onlinePaused", minRole: "manager" },
  { label: "Staff", path: "/store-admin/staff", icon: Users, minRole: "manager" },
  { label: "Settings", path: "/store-admin/settings", icon: Settings, minRole: "owner" },
  { label: "Setup wizard", path: "/store-admin/onboarding", icon: Wand2, minRole: "owner" },
];

export const ALL_ADMIN_NAV_ITEMS = [...MAIN_NAV_ITEMS, ...MORE_NAV_ITEMS];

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

export default function StoreAdminLayout({ children }: StoreAdminLayoutProps) {
  const nested = useContext(InsideAdminLayout);
  if (nested) return <>{children}</>;
  const activeStoreId = useActiveStoreId();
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
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [moreExpanded, setMoreExpanded] = useState(true);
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
        return;
      }
      refreshedFor.current = saved;
      refresh().catch(() => {});
    } else if (!saved && stores.length > 0) {
      setActiveStoreId(stores[0].id);
    }
  }, [stores, refresh]);

  const loadExtraCounts = useCallback(async () => {
    if (!activeStoreId) return;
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
  }, [activeStoreId]);

  useEffect(() => {
    loadExtraCounts();
    const t = setInterval(loadExtraCounts, 45000);
    return () => clearInterval(t);
  }, [loadExtraCounts, location]);

  useEffect(() => setMobileMoreOpen(false), [location]);

  const activeStore = stores.find((s) => s.id === activeStoreId);
  const role = activeStore?.role;

  const logout = () => {
    staffLogout();
    setLocation("/auth");
  };

  const isPosPage = location === "/store-admin/pos";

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
      <div className="h-14 px-3 flex items-center justify-between border-b border-slate-100 shrink-0">
        <Link href="/store-admin" className="flex items-center gap-2">
          <span className="w-8 h-8 rounded-lg bg-teal-700 text-white grid place-items-center font-display font-extrabold text-sm">
            CP
          </span>
          <span className="font-display font-extrabold text-[17px] tracking-tight text-slate-900">CartPilot</span>
        </Link>
        <div className="flex items-center gap-1">
          <AskSheet storeId={activeStoreId} />
          <ApprovalsBell storeId={activeStoreId} role={role} />
        </div>
      </div>

      {/* Store Switcher */}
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
        {/* Main group */}
        <ul className="space-y-1">
          {MAIN_NAV_ITEMS.filter((item) => hasRole(role, item.minRole)).map((item) => {
            const Icon = item.icon;
            const active = item.exact ? location === item.path : location === item.path || location.startsWith(`${item.path}/`);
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
                  {renderBadge(item.badgeKey)}
                </Link>
              </li>
            );
          })}
        </ul>

        {/* More group */}
        {MORE_NAV_ITEMS.some((it) => hasRole(role, it.minRole)) && (
          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setMoreExpanded(!moreExpanded)}
              className="w-full flex items-center justify-between px-2 py-1 text-xs font-semibold text-slate-400 hover:text-slate-600"
            >
              <span>More</span>
              {moreExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
            {moreExpanded && (
              <ul className="mt-1 space-y-0.5 pl-1">
                {MORE_NAV_ITEMS.filter((item) => hasRole(role, item.minRole)).map((item) => {
                  const Icon = item.icon;
                  const active = location === item.path || location.startsWith(`${item.path}/`);
                  return (
                    <li key={item.path}>
                      <Link
                        href={item.path}
                        aria-current={active ? "page" : undefined}
                        className={`h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-xs transition-colors ${
                          active
                            ? "bg-teal-50 text-teal-900 font-semibold"
                            : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        }`}
                      >
                        <Icon className={`w-4 h-4 shrink-0 ${active ? "text-teal-700" : "text-slate-400"}`} />
                        <span className="flex-1 truncate">{item.label}</span>
                        {renderBadge(item.badgeKey)}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </nav>

      {/* Footer */}
      <div className="border-t border-slate-100 p-3 space-y-2 shrink-0">
        {failedCount > 0 && (
          <Link
            href="/store-admin/pos?failed=1"
            className="w-full h-9 px-2.5 rounded-lg bg-rose-50 text-rose-800 text-xs font-semibold flex items-center gap-2"
          >
            <WifiOff className="w-4 h-4" />
            {failedCount} offline bill{failedCount > 1 ? "s" : ""} didn't save. Fix now
          </Link>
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
          <div
            className={`h-8 px-2.5 flex items-center gap-2 text-xs rounded-lg ${
              !isOnline
                ? "text-amber-800 bg-amber-50"
                : apiDegraded
                ? "text-amber-800 bg-amber-50"
                : "text-emerald-700 bg-emerald-50/50"
            }`}
          >
            {!isOnline ? (
              <>
                <WifiOff className="w-4 h-4 text-amber-600" />
                <span>Offline. Billing still works</span>
              </>
            ) : apiDegraded ? (
              <>
                <WifiOff className="w-4 h-4 text-amber-600" />
                <span>Server degraded (offline mode)</span>
              </>
            ) : (
              <>
                <Wifi className="w-4 h-4 text-emerald-600" />
                <span>Online, all sales synced</span>
              </>
            )}
          </div>
        )}
        <a
          href="/"
          target="_blank"
          rel="noreferrer"
          className="h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-xs text-slate-600 hover:bg-slate-100"
        >
          <ExternalLink className="w-4 h-4 text-slate-400" />
          View storefront
        </a>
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
      <div className="min-h-screen bg-slate-50 pb-16 md:pb-0">
        {/* Desktop Sidebar */}
        <aside className="hidden md:block fixed inset-y-0 left-0 w-64 border-r border-slate-200 z-30">
          {sidebar}
        </aside>

        {/* Mobile Top Header */}
        <div className="md:hidden sticky top-0 z-30 h-14 bg-white border-b border-slate-200 flex items-center justify-between px-3">
          <Link href="/store-admin" className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-teal-700 text-white grid place-items-center font-display font-extrabold text-xs shrink-0">
              CP
            </span>
            <span className="font-semibold text-sm text-slate-900 truncate">
              {activeStore?.name || "CartPilot"}
            </span>
          </Link>
          <div className="flex items-center gap-1.5 shrink-0">
            <AskSheet storeId={activeStoreId} />
            <ApprovalsBell storeId={activeStoreId} role={role} />
          </div>
        </div>

        {/* Global sticky new order banner (POS page renders its own slim banner) */}
        {!isPosPage && <NewOrderAlert />}

        {/* Page Content */}
        <main className="md:pl-64">
          <div
            key={location.startsWith("/store-admin/onboarding") ? "onboarding" : activeStoreId}
            className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6"
          >
            {children}
          </div>
        </main>

        {/* Mobile Bottom Navigation Bar (Section 1.2: Today · Billing · Orders · Stock · More) */}
        <nav
          className="md:hidden fixed bottom-0 inset-x-0 h-14 bg-white border-t border-slate-200 flex items-center justify-around z-40 px-1 shadow-lg"
          aria-label="Mobile navigation"
        >
          <Link
            href="/store-admin"
            className={`flex flex-col items-center justify-center flex-1 h-full py-1 text-[10px] font-medium transition-colors ${
              location === "/store-admin" ? "text-teal-700 font-bold" : "text-slate-500 hover:text-slate-900"
            }`}
          >
            <CalendarCheck className="w-5 h-5 mb-0.5" />
            <span>Today</span>
          </Link>

          <Link
            href="/store-admin/pos"
            className={`flex flex-col items-center justify-center flex-1 h-full py-1 text-[10px] font-medium transition-colors ${
              location.startsWith("/store-admin/pos") ? "text-teal-700 font-bold" : "text-slate-500 hover:text-slate-900"
            }`}
          >
            <ScanBarcode className="w-5 h-5 mb-0.5" />
            <span>Billing</span>
          </Link>

          <Link
            href="/store-admin/orders"
            className={`relative flex flex-col items-center justify-center flex-1 h-full py-1 text-[10px] font-medium transition-colors ${
              location.startsWith("/store-admin/orders") ? "text-teal-700 font-bold" : "text-slate-500 hover:text-slate-900"
            }`}
          >
            <ClipboardList className="w-5 h-5 mb-0.5" />
            <span>Orders</span>
            {waitingCount > 0 && (
              <span className="absolute top-1 right-2 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-bold grid place-items-center">
                {waitingCount}
              </span>
            )}
          </Link>

          <Link
            href="/store-admin/stock"
            className={`flex flex-col items-center justify-center flex-1 h-full py-1 text-[10px] font-medium transition-colors ${
              location.startsWith("/store-admin/stock") ? "text-teal-700 font-bold" : "text-slate-500 hover:text-slate-900"
            }`}
          >
            <Package className="w-5 h-5 mb-0.5" />
            <span>Stock</span>
          </Link>

          <button
            type="button"
            onClick={() => setMobileMoreOpen(true)}
            className={`flex flex-col items-center justify-center flex-1 h-full py-1 text-[10px] font-medium transition-colors ${
              mobileMoreOpen ? "text-teal-700 font-bold" : "text-slate-500 hover:text-slate-900"
            }`}
          >
            <MoreHorizontal className="w-5 h-5 mb-0.5" />
            <span>More</span>
          </button>
        </nav>

        {/* Mobile "More" Sheet */}
        <Sheet open={mobileMoreOpen} onOpenChange={setMobileMoreOpen}>
          <SheetContent side="bottom" className="p-0 rounded-t-2xl max-h-[85vh] flex flex-col">
            <SheetTitle className="sr-only">More options</SheetTitle>
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <span className="font-bold text-sm text-slate-900">More store options</span>
              <span className="text-xs text-slate-500 capitalize">{activeStore?.name} ({role})</span>
            </div>
            <div className="p-4 overflow-y-auto space-y-2 flex-1">
              {hasRole(role, "manager") && (
                <Link
                  href="/store-admin/money"
                  className="flex items-center gap-3 p-3 rounded-xl border border-slate-100 hover:bg-slate-50 text-slate-800 text-sm font-semibold"
                >
                  <IndianRupee className="w-5 h-5 text-teal-700" />
                  <span className="flex-1">Money & Cash Close</span>
                  {extraCounts.yesterdayUnclosed && (
                    <span className="text-[10px] bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full font-bold">
                      Close needed
                    </span>
                  )}
                </Link>
              )}

              {MORE_NAV_ITEMS.filter((item) => hasRole(role, item.minRole)).map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.path}
                    href={item.path}
                    className="flex items-center gap-3 p-3 rounded-xl border border-slate-100 hover:bg-slate-50 text-slate-800 text-sm font-semibold"
                  >
                    <Icon className="w-5 h-5 text-teal-700" />
                    <span className="flex-1">{item.label}</span>
                    {renderBadge(item.badgeKey)}
                  </Link>
                );
              })}
            </div>
            <div className="p-4 border-t border-slate-100 bg-slate-50 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  {user?.name || user?.email || "Account"}
                </span>
                <span className="text-[11px] text-slate-500">
                  {!isOnline ? "Offline" : apiDegraded ? "Degraded" : "Online"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    setChangePasswordOpen(true);
                  }}
                  className="h-8 text-xs font-bold gap-1"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Password
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    handleLogoutAllDevices();
                  }}
                  className="h-8 text-xs font-bold gap-1 text-amber-700 hover:text-amber-800"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Logout devices
                </Button>
              </div>
              <button
                type="button"
                onClick={logout}
                className="w-full pt-2 text-center text-xs text-rose-600 font-bold flex items-center justify-center gap-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign out of CartPilot
              </button>
            </div>
          </SheetContent>
        </Sheet>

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
