import React, { useState, useEffect, useCallback, useMemo } from "react";
import { useLocation } from "wouter";
import { Search, RefreshCw, ShoppingBag, Clock, PackageCheck, CheckCircle2 } from "lucide-react";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth } from "@/contexts/AuthContext";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { OrderCard, StoreOrder } from "@/components/store-admin/orders/OrderCard";
import { useOrderInbox } from "@/hooks/useOrderInbox";
import { toast } from "sonner";

type TabKey = "new" | "packing" | "ready" | "done_today";

export default function StoreOrdersBoard() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const [location] = useLocation();

  // Parse initial tab from URL query if present
  const initialTab = useMemo<TabKey>(() => {
    try {
      const search = window.location.search;
      const params = new URLSearchParams(search);
      const t = params.get("tab");
      if (t === "new" || t === "packing" || t === "ready" || t === "done_today") {
        return t;
      }
    } catch {
      // ignore
    }
    return "new";
  }, []);

  const [currentTab, setCurrentTab] = useState<TabKey>(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [orders, setOrders] = useState<StoreOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const { refresh: refreshInboxSummary, waitingCount } = useOrderInbox();

  const loadOrders = useCallback(async (isSilent = false) => {
    if (!storeId) return;
    if (!isSilent) setLoading(true);
    else setRefreshing(true);

    try {
      const res = await platformApi.getStoreOrders(storeId, {
        tab: currentTab,
        search: searchQuery.trim() || undefined,
      });
      setOrders(res.orders || []);
    } catch (err: any) {
      toast.error(err.message || "Failed to load orders");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [storeId, currentTab, searchQuery]);

  useEffect(() => {
    loadOrders();
    const timer = setInterval(() => loadOrders(true), 12000);
    return () => clearInterval(timer);
  }, [loadOrders, waitingCount]);

  const handleTransition = async (orderId: string, nextStatus: string, payload: any = {}) => {
    if (!storeId) return;
    try {
      await platformApi.transitionStoreOrder(storeId, orderId, {
        to_status: nextStatus,
        pickup_code: payload.pickup_code,
        collected_mode: payload.collected_mode,
        note: payload.note,
      });
      toast.success(`Order moved to ${nextStatus.toLowerCase().replace(/_/g, " ")}`);
      await Promise.all([loadOrders(true), refreshInboxSummary()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to update order status");
      throw err;
    }
  };

  const handleCancel = async (orderId: string, reason: string) => {
    if (!storeId) return;
    try {
      await platformApi.cancelStoreOrder(storeId, orderId, reason);
      toast.success("Order cancelled");
      await Promise.all([loadOrders(true), refreshInboxSummary()]);
    } catch (err: any) {
      toast.error(err.message || "Failed to cancel order");
      throw err;
    }
  };

  // Filter orders by search locally as well for immediate feel
  const filteredOrders = useMemo(() => {
    if (!searchQuery.trim()) return orders;
    const q = searchQuery.toLowerCase().trim();
    return orders.filter((o) => {
      const code = o.short_code?.toLowerCase() || "";
      const name = o.customer_name?.toLowerCase() || "";
      const phone = o.customer_phone?.replace(/\D/g, "") || "";
      return code.includes(q) || name.includes(q) || phone.endsWith(q);
    });
  }, [orders, searchQuery]);

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            Online Orders
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Accept incoming shopper orders, track packing, and complete counter handovers or deliveries.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
            <Input
              placeholder="Search code, name, phone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-8 text-xs h-9 bg-white"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => loadOrders(false)}
            disabled={loading || refreshing}
            className="h-9 shrink-0 text-xs gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      </div>

      {/* Tabs navigation */}
      <Tabs
        value={currentTab}
        onValueChange={(val) => {
          setCurrentTab(val as TabKey);
          try {
            const url = new URL(window.location.href);
            url.searchParams.set("tab", val);
            window.history.replaceState({}, "", url.toString());
          } catch {
            // ignore
          }
        }}
        className="w-full"
      >
        <TabsList className="grid grid-cols-2 sm:grid-cols-4 w-full h-auto p-1 bg-slate-200/70 rounded-xl gap-1">
          <TabsTrigger
            value="new"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <Clock className="w-4 h-4 text-amber-600" />
            <span>New</span>
            {waitingCount > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[11px] font-extrabold animate-pulse">
                {waitingCount}
              </span>
            )}
          </TabsTrigger>

          <TabsTrigger
            value="packing"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <ShoppingBag className="w-4 h-4 text-indigo-600" />
            <span>Packing</span>
          </TabsTrigger>

          <TabsTrigger
            value="ready"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <PackageCheck className="w-4 h-4 text-emerald-600" />
            <span>Ready / On the way</span>
          </TabsTrigger>

          <TabsTrigger
            value="done_today"
            className="h-10 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 data-[state=active]:bg-white data-[state=active]:shadow-sm rounded-lg"
          >
            <CheckCircle2 className="w-4 h-4 text-slate-500" />
            <span>Done today</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {/* Orders Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pt-2">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-64 rounded-2xl border border-slate-200 bg-white p-5 animate-pulse space-y-4"
            >
              <div className="h-6 bg-slate-100 rounded w-1/3" />
              <div className="h-16 bg-slate-100 rounded-xl" />
              <div className="h-20 bg-slate-100 rounded-xl" />
              <div className="h-10 bg-slate-100 rounded-lg" />
            </div>
          ))}
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center max-w-md mx-auto my-6 space-y-3">
          <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 grid place-items-center mx-auto text-xl">
            📦
          </div>
          <h3 className="font-bold text-base text-slate-900">
            {searchQuery ? "No matching orders found" : `No orders in "${currentTab.replace("_", " ")}"`}
          </h3>
          <p className="text-xs text-slate-500 leading-relaxed">
            {currentTab === "new"
              ? "New online orders from customers will appear here with an audio alert. Keep this tab open."
              : currentTab === "packing"
              ? "Accepted orders being packed will show here."
              : currentTab === "ready"
              ? "Orders packed and awaiting customer collection or delivery handover."
              : "Orders completed, cancelled or expired today."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 pt-2">
          {filteredOrders.map((ord) => (
            <OrderCard
              key={ord.id}
              order={ord}
              storeName={activeStore?.name || "our shop"}
              onTransition={handleTransition}
              onCancel={handleCancel}
            />
          ))}
        </div>
      )}
    </div>
  );
}
