import React, { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  Store,
  ShoppingCart,
  Package,
  Layers,
  ClipboardList,
  Settings,
  Sparkles,
  Wifi,
  WifiOff,
  RefreshCw,
  LogOut,
  ChevronDown,
  Bot,
  Truck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { platformApi, getAuthToken, clearAuthToken } from "@/lib/api/platform";
import { useOfflineSync } from "@/lib/offlineQueue";

interface StoreAdminLayoutProps {
  children: React.ReactNode;
}

export default function StoreAdminLayout({ children }: StoreAdminLayoutProps) {
  const [location, setLocation] = useLocation();
  const [userProfile, setUserProfile] = useState<any>(null);
  const [stores, setStores] = useState<any[]>([]);
  const [activeStoreId, setActiveStoreId] = useState<string>("");
  const [loading, setLoading] = useState(true);

  // Load active store from localStorage or query
  useEffect(() => {
    const savedStoreId = localStorage.getItem("cartpilot_active_store");
    if (savedStoreId) setActiveStoreId(savedStoreId);

    platformApi
      .getMe()
      .then((data) => {
        setUserProfile(data.user);
        const storeList = data.memberships
          ?.filter((m: any) => m.store_id)
          .map((m: any) => ({
            id: m.store_id,
            name: m.store_name || `Store (${m.store_id})`,
            role: m.role,
          })) || [];

        setStores(storeList);
        if (!savedStoreId && storeList.length > 0) {
          setActiveStoreId(storeList[0].id);
          localStorage.setItem("cartpilot_active_store", storeList[0].id);
        }
      })
      .catch((err) => {
        console.error("Failed to fetch user profile", err);
      })
      .finally(() => setLoading(false));
  }, []);

  const handleSelectStore = (storeId: string) => {
    setActiveStoreId(storeId);
    localStorage.setItem("cartpilot_active_store", storeId);
  };

  const handleLogout = () => {
    clearAuthToken();
    setLocation("/auth");
  };

  const { isOnline, pendingCount, triggerSync } = useOfflineSync(activeStoreId);

  const activeStore = stores.find((s) => s.id === activeStoreId);

  const navItems = [
    { label: "POS / Register", path: "/store-admin/pos", icon: ShoppingCart },
    { label: "Incoming Orders", path: "/store-admin/orders", icon: ClipboardList },
    { label: "Ops Agent Inbox", path: "/store-admin/ops", icon: Bot },
    { label: "Procurement & POs", path: "/store-admin/procurement", icon: Truck },
    { label: "Products & Listings", path: "/store-admin/products", icon: Package },
    { label: "Inventory & Ledger", path: "/store-admin/inventory", icon: Layers },
    { label: "Stock Counts", path: "/store-admin/counts", icon: Sparkles },
    { label: "Store Settings", path: "/store-admin/settings", icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col font-sans">
      {/* Top Header */}
      <header className="sticky top-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 lg:px-8 py-3 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Link href="/store-admin/pos" className="flex items-center gap-2">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 flex items-center justify-center text-white shadow-md shadow-emerald-500/20">
              <Store className="h-5 w-5" />
            </div>
            <div>
              <span className="font-bold text-lg text-slate-900 dark:text-white tracking-tight">
                CartPilot <span className="text-emerald-600 dark:text-emerald-400 font-medium text-sm ml-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800">Store Ops</span>
              </span>
            </div>
          </Link>

          {/* Store Switcher */}
          {stores.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="ml-4 gap-2 border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60">
                  <span className="font-semibold text-slate-800 dark:text-slate-200 truncate max-w-[140px]">
                    {activeStore?.name || "Select Store"}
                  </span>
                  <Badge variant="secondary" className="text-[10px] uppercase font-mono px-1 py-0">
                    {activeStore?.role || "Staff"}
                  </Badge>
                  <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                {stores.map((s) => (
                  <DropdownMenuItem key={s.id} onClick={() => handleSelectStore(s.id)} className="flex items-center justify-between">
                    <span className="truncate">{s.name}</span>
                    <Badge variant="outline" className="text-[10px]">{s.role}</Badge>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {/* Right Status Badges & User Profile */}
        <div className="flex items-center gap-3">
          {/* Offline Sync Status Badge */}
          {pendingCount > 0 ? (
            <Badge variant="destructive" className="flex items-center gap-1.5 cursor-pointer animate-pulse" onClick={triggerSync} title="Click to sync now">
              <RefreshCw className="h-3 w-3 animate-spin" />
              <span>{pendingCount} offline sale{pendingCount > 1 ? "s" : ""} pending sync</span>
            </Badge>
          ) : isOnline ? (
            <Badge variant="outline" className="text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 flex items-center gap-1 text-xs">
              <Wifi className="h-3 w-3" /> Online
            </Badge>
          ) : (
            <Badge variant="outline" className="text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 flex items-center gap-1 text-xs">
              <WifiOff className="h-3 w-3" /> Offline Mode (POS active)
            </Badge>
          )}

          <Link href="/store-admin/onboarding">
            <Button variant="ghost" size="sm" className="gap-1.5 text-slate-600 hover:text-emerald-600">
              <Sparkles className="h-4 w-4 text-emerald-500" />
              <span className="hidden sm:inline">Onboarding Wizard</span>
            </Button>
          </Link>

          <Button variant="ghost" size="sm" onClick={handleLogout} className="text-slate-500 hover:text-rose-600" title="Sign out">
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </header>

      {/* Main Nav Bar */}
      <nav className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 lg:px-8 flex items-center gap-1 overflow-x-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = location === item.path || location.startsWith(`${item.path}/`);
          return (
            <Link key={item.path} href={item.path}>
              <span
                className={`flex items-center gap-2 px-3 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                  isActive
                    ? "border-emerald-600 text-emerald-600 dark:text-emerald-400 font-semibold"
                    : "border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:border-slate-300"
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </span>
            </Link>
          );
        })}
      </nav>

      {/* Page Body */}
      <main className="flex-1 p-4 lg:p-8 max-w-7xl mx-auto w-full">
        {children}
      </main>
    </div>
  );
}
