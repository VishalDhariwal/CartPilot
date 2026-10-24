import React, { useState, useEffect, useCallback } from "react";
import { Link, useLocation } from "wouter";
import {
  CalendarCheck,
  TrendingUp,
  AlertTriangle,
  Clock,
  ArrowRight,
  Phone,
  CheckCircle2,
  XCircle,
  HelpCircle,
  ChevronDown,
  ChevronRight,
  Wifi,
  WifiOff,
  RefreshCw,
  ShoppingBag,
  ExternalLink,
  ShieldAlert,
  Share2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth, hasRole } from "@/contexts/AuthContext";
import { useOfflineSync } from "@/lib/offlineQueue";
import { useOrderInbox } from "@/hooks/useOrderInbox";
import { rupees, formatQty } from "@/lib/pricing";
import { toast } from "sonner";

export default function TodayPage() {
  const storeId = useActiveStoreId();
  const { staff, stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const [, setLocation] = useLocation();

  const { isOnline, pendingCount, failedCount } = useOfflineSync(storeId);
  const { waitingCount } = useOrderInbox();

  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [pauseDialogOpen, setPauseDialogOpen] = useState(false);
  const [pauseNote, setPauseNote] = useState("");
  const [pausing, setPausing] = useState(false);
  const [expandedWhy, setExpandedWhy] = useState<Record<number, boolean>>({});

  const loadTodayData = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getToday(storeId);
      setData(res);
    } catch (err: any) {
      toast.error(err.message || "Failed to load today's dashboard");
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    loadTodayData();
    const timer = setInterval(loadTodayData, 30000);
    return () => clearInterval(timer);
  }, [loadTodayData, waitingCount]);

  const canSeeMoney = data?.viewer?.can_see_money ?? hasRole(role, "manager");
  const isOwnerOrManager = hasRole(role, "manager");

  const getGreeting = () => {
    const hr = new Date().getHours();
    const name = data?.viewer?.name || staff?.name?.split(" ")[0] || "there";
    if (hr < 12) return `Good morning, ${name}`;
    if (hr < 17) return `Good afternoon, ${name}`;
    return `Good evening, ${name}`;
  };

  const toggleOnlinePause = async () => {
    if (!storeId || !isOwnerOrManager) return;
    const currentPaused = data?.store?.online_paused;
    setPausing(true);
    try {
      await platformApi.updateStore(storeId, {
        settings: {
          online_paused: !currentPaused,
          online_paused_note: !currentPaused ? pauseNote : "",
        },
      });
      toast.success(
        !currentPaused
          ? "Online shop paused. Customers will see your note."
          : "Online shop is now open for customer orders."
      );
      setPauseDialogOpen(false);
      setPauseNote("");
      await loadTodayData();
    } catch (err: any) {
      toast.error(err.message || "Failed to update online status");
    } finally {
      setPausing(false);
    }
  };

  const handleQuickApproval = async (id: string, decision: "approved" | "rejected") => {
    if (!storeId) return;
    try {
      await platformApi.decideApproval(storeId, id, decision);
      toast.success(`Request ${decision}`);
      await loadTodayData();
    } catch (err: any) {
      toast.error(err.message || "Failed to submit decision");
    }
  };

  // Compile full needs_you list (backend + client-side failed offline bills)
  const fullNeedsYou = React.useMemo(() => {
    const list = [...(data?.needs_you || [])];
    if (failedCount > 0) {
      list.unshift({
        kind: "offline_failed",
        severity: "red",
        text: `${failedCount} offline bill${failedCount > 1 ? "s" : ""} didn't save`,
        link: "/store-admin/pos?failed=1",
        button_text: "Fix bills",
      });
    }
    return list;
  }, [data?.needs_you, failedCount]);

  // Evening summary WhatsApp generator (Section 8.6)
  const openEveningSummaryWhatsApp = () => {
    const storeName = data?.store?.name || activeStore?.name || "CartPilot Kirana";
    const dateStr = new Date().toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });

    const lines = [
      `${storeName} · ${dateStr}`,
      data?.today?.sales_paise != null
        ? `Sales ₹${(data.today.sales_paise / 100).toLocaleString("en-IN")} (${data.today.bills || 0} bills) · Online ₹${((data.today.online_paise || 0) / 100).toLocaleString("en-IN")}`
        : null,
      data?.today?.profit_paise != null
        ? `Approx profit ₹${(data.today.profit_paise / 100).toLocaleString("en-IN")}`
        : null,
      data?.stock?.out > 0
        ? `Out of stock: ${data.stock.out} items`
        : null,
      data?.yesterday_closed === false
        ? `Cash closing needed for yesterday`
        : null,
    ].filter(Boolean);

    const text = encodeURIComponent(lines.join("\n"));
    const ownerPhone = (activeStore as any)?.settings?.owner_whatsapp?.replace(/\D/g, "") || "";
    const url = ownerPhone
      ? `https://wa.me/91${ownerPhone}?text=${text}`
      : `https://wa.me/?text=${text}`;
    window.open(url, "_blank");
  };

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="h-16 bg-slate-200/60 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 bg-slate-200/60 rounded-2xl animate-pulse" />
          ))}
        </div>
        <div className="h-48 bg-slate-200/60 rounded-2xl animate-pulse" />
      </div>
    );
  }

  const isEvening = new Date().getHours() >= 19;
  const isOnlinePaused = Boolean(data?.store?.online_paused);

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* 5.1 (1) TodayHeader */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm">
        <div>
          <h1 className="text-xl sm:text-2xl font-display font-extrabold text-slate-900 tracking-tight">
            {getGreeting()}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            {data?.store?.name || activeStore?.name || "Your Kirana"} ·{" "}
            {new Date().toLocaleDateString("en-IN", {
              weekday: "long",
              day: "numeric",
              month: "short",
              year: "numeric",
            })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Online shop Open / Paused status chip */}
          {isOwnerOrManager ? (
            <button
              type="button"
              onClick={() => {
                setPauseNote(data?.store?.online_paused_note || "");
                setPauseDialogOpen(true);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition-colors ${
                isOnlinePaused
                  ? "bg-amber-100 border-amber-300 text-amber-900 hover:bg-amber-200"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isOnlinePaused ? "bg-amber-600" : "bg-emerald-600"
                }`}
              />
              Online shop: {isOnlinePaused ? "Paused" : "Open"}
            </button>
          ) : (
            <span
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border ${
                isOnlinePaused
                  ? "bg-amber-100 border-amber-300 text-amber-900"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  isOnlinePaused ? "bg-amber-600" : "bg-emerald-600"
                }`}
              />
              Online shop: {isOnlinePaused ? "Paused" : "Open"}
            </span>
          )}

          {/* Sync status chip */}
          <span
            className={`px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 border ${
              isOnline
                ? "bg-slate-50 border-slate-200 text-slate-700"
                : "bg-amber-50 border-amber-200 text-amber-800"
            }`}
          >
            {isOnline ? (
              <>
                <Wifi className="w-3.5 h-3.5 text-emerald-600" /> Synced
              </>
            ) : (
              <>
                <WifiOff className="w-3.5 h-3.5 text-amber-600" /> Offline
              </>
            )}
          </span>
        </div>
      </div>

      {/* 5.1 (2) TodayTiles (Max 4 tiles) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Tile 1: Sales today */}
        {canSeeMoney ? (
          <Link
            href="/store-admin/money"
            className="bg-white border border-slate-200 hover:border-teal-500 rounded-2xl p-4 sm:p-5 shadow-sm transition-all block group"
          >
            <span className="text-xs font-semibold text-slate-400 block group-hover:text-teal-700">
              Sales today
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
              {data?.today?.sales_paise != null ? rupees(data.today.sales_paise) : "—"}
            </div>
            <p className="text-[11px] text-slate-500 mt-1 truncate">
              Counter {data?.today?.counter_paise ? rupees(data.today.counter_paise) : "₹0"} · Online{" "}
              {data?.today?.online_paise ? rupees(data.today.online_paise) : "₹0"}
            </p>
          </Link>
        ) : (
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm">
            <span className="text-xs font-semibold text-slate-400 block">Bills today</span>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
              {data?.today?.bills ?? 0}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Cashier counter bills</p>
          </div>
        )}

        {/* Tile 2: Approx profit */}
        {canSeeMoney ? (
          <Link
            href="/store-admin/money"
            className="bg-white border border-slate-200 hover:border-teal-500 rounded-2xl p-4 sm:p-5 shadow-sm transition-all block group"
          >
            <span className="text-xs font-semibold text-slate-400 block group-hover:text-teal-700">
              Approx profit
            </span>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
              {data?.today?.profit_paise != null ? rupees(data.today.profit_paise) : "—"}
            </div>
            <p className="text-[11px] text-slate-500 mt-1 truncate">
              Cost known for {data?.today?.profit_cost_coverage_pct ?? 0}% of sales
            </p>
          </Link>
        ) : (
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm">
            <span className="text-xs font-semibold text-slate-400 block">Today's Shift</span>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
              Active
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Counter ready</p>
          </div>
        )}

        {/* Tile 3: Online orders */}
        <Link
          href="/store-admin/orders"
          className="bg-white border border-slate-200 hover:border-teal-500 rounded-2xl p-4 sm:p-5 shadow-sm transition-all block group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-400 block group-hover:text-teal-700">
              Online orders
            </span>
            {(data?.orders?.waiting || 0) > 0 && (
              <span className="w-2 h-2 rounded-full bg-rose-600 animate-pulse" />
            )}
          </div>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
            {data?.orders?.waiting ?? 0}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 truncate">
            {data?.orders?.done_today ?? 0} done today · {data?.orders?.packing ?? 0} packing
          </p>
        </Link>

        {/* Tile 4: Stock alerts */}
        <Link
          href="/store-admin/stock?filter=low"
          className="bg-white border border-slate-200 hover:border-teal-500 rounded-2xl p-4 sm:p-5 shadow-sm transition-all block group"
        >
          <span className="text-xs font-semibold text-slate-400 block group-hover:text-teal-700">
            Stock alerts
          </span>
          <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
            {(data?.stock?.low || 0) + (data?.stock?.out || 0)}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 truncate">
            {data?.stock?.low ?? 0} running low · {data?.stock?.out ?? 0} out of stock
          </p>
        </Link>
      </div>

      {/* Ratings this week line (Spec 13 §3.3) */}
      {data?.ratings_week?.count > 0 && (
        <div className="flex items-center justify-between px-4 py-2.5 bg-amber-50/80 border border-amber-200/70 rounded-2xl text-xs text-amber-900 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="text-amber-500 font-extrabold text-sm">★</span>
            <span className="font-bold">Ratings this week:</span>
            <span className="font-extrabold text-slate-900 bg-white px-2 py-0.5 rounded-md border border-amber-200 shadow-xs">
              ★ {data.ratings_week.avg}
            </span>
            <span className="text-amber-800 text-[11px]">
              ({data.ratings_week.count} review{data.ratings_week.count > 1 ? "s" : ""})
            </span>
          </div>
          <Link
            href="/store-admin/orders?tab=ratings"
            className="text-xs font-extrabold text-amber-900 hover:text-amber-950 hover:underline flex items-center gap-0.5"
          >
            <span>Reviews</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}

      {/* 5.1 (3) NeedsYouNow: Priority Action List */}
      {fullNeedsYou.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
              <h3 className="font-extrabold text-base text-slate-900">Needs you now</h3>
            </div>
            <span className="text-xs text-slate-400">{fullNeedsYou.length} action items</span>
          </div>

          <div className="divide-y divide-slate-100">
            {fullNeedsYou.slice(0, 6).map((item: any, idx: number) => {
              const isRed = item.severity === "red";
              return (
                <div
                  key={idx}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 first:pt-1"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${
                        isRed ? "bg-rose-600" : "bg-amber-500"
                      }`}
                    />
                    <div>
                      <p className="text-xs sm:text-sm font-semibold text-slate-900 leading-snug">
                        {item.text}
                      </p>
                      {item.meta?.details && (
                        <p className="text-[11px] text-slate-500 mt-0.5">{item.meta.details}</p>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 pl-4 sm:pl-0">
                    {item.phone ? (
                      <a
                        href={`tel:${item.phone}`}
                        className="h-8 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        Call customer
                      </a>
                    ) : item.link ? (
                      <Link
                        href={item.link}
                        className={`h-8 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shadow-sm ${
                          isRed
                            ? "bg-rose-600 hover:bg-rose-700 text-white"
                            : "bg-slate-900 hover:bg-slate-800 text-white"
                        }`}
                      >
                        <span>{item.button_text || "Take action"}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 5.1 (4) TodayBrief (Max 3 lines, with expandable "Why?") */}
      {data?.brief && data.brief.length > 0 && (
        <div className="bg-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-teal-400 text-base">✦</span>
              <h3 className="font-extrabold text-sm text-slate-200 uppercase tracking-wider">
                Store Pulse
              </h3>
            </div>
            <span className="text-[11px] text-slate-400">Rule-based insights</span>
          </div>

          <div className="space-y-2.5">
            {data.brief.map((b: any, idx: number) => {
              const isWhyOpen = Boolean(expandedWhy[idx]);
              return (
                <div key={idx} className="bg-slate-800/80 rounded-xl p-3 border border-slate-700">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-xs sm:text-sm text-slate-100 font-medium leading-relaxed">
                      {b.text}
                    </p>
                    {b.why && Object.keys(b.why).length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedWhy((prev) => ({ ...prev, [idx]: !prev[idx] }))
                        }
                        className="text-[11px] font-bold text-teal-400 hover:text-teal-300 shrink-0 inline-flex items-center gap-0.5"
                      >
                        <span>Why?</span>
                        {isWhyOpen ? (
                          <ChevronDown className="w-3 h-3" />
                        ) : (
                          <ChevronRight className="w-3 h-3" />
                        )}
                      </button>
                    )}
                  </div>

                  {isWhyOpen && b.why && (
                    <div className="mt-2 pt-2 border-t border-slate-700/80 text-[11px] text-slate-300 grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {Object.entries(b.why).map(([k, v]) => (
                        <div key={k} className="bg-slate-900/60 p-2 rounded-lg">
                          <span className="text-slate-400 capitalize block text-[10px]">
                            {k.replace(/_/g, " ")}
                          </span>
                          <span className="font-bold text-slate-200">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 5.1 (5) ApprovalsCard (Top 3 pending approvals) */}
      {isOwnerOrManager && data?.approvals && data.approvals.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold text-base text-slate-900 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-600" />
              Pending Approvals
            </h3>
            <span className="text-xs font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full">
              {data.approvals.length} waiting
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {data.approvals.slice(0, 3).map((appr: any) => (
              <div
                key={appr.id}
                className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2 flex flex-col justify-between"
              >
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    {appr.kind.replace(/_/g, " ")}
                  </span>
                  <div className="text-xs font-bold text-slate-900 mt-0.5">{appr.title}</div>
                  <div className="text-[11px] text-slate-600 mt-0.5">{appr.subtitle}</div>
                </div>

                <div className="flex gap-2 pt-2 border-t border-slate-200/60">
                  <Button
                    size="sm"
                    onClick={() => handleQuickApproval(appr.id, "approved")}
                    className="flex-1 h-7 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white"
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleQuickApproval(appr.id, "rejected")}
                    className="h-7 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                  >
                    Reject
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5.1 (6) Running out and Not selling side-by-side */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Running Out */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold text-sm sm:text-base text-slate-900">
              Running out soon
            </h3>
            <Link
              href="/store-admin/buying"
              className="text-xs font-bold text-teal-700 hover:underline"
            >
              Make shopping list →
            </Link>
          </div>

          {data?.running_out && data.running_out.length > 0 ? (
            <div className="divide-y divide-slate-100">
              {data.running_out.slice(0, 5).map((it: any) => (
                <div key={it.product_id} className="py-2.5 flex items-center justify-between text-xs">
                  <div className="min-w-0 mr-2">
                    <span className="font-bold text-slate-900 block truncate">{it.name}</span>
                    <span className="text-[11px] text-slate-500">
                      {formatQty(it.on_hand, it.unit)} left · sells ~{formatQty(it.per_day, it.unit)}/day
                    </span>
                  </div>
                  <span className="font-extrabold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full shrink-0">
                    {it.days_left != null ? `~${Number(it.days_left).toFixed(1)} days` : "Low"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-400 py-6 text-center">
              All fast-selling items have healthy stock levels.
            </p>
          )}
        </div>

        {/* Not Selling (owner/manager only) */}
        {canSeeMoney ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-extrabold text-sm sm:text-base text-slate-900">Not selling</h3>
                <p className="text-[11px] text-slate-500">
                  {rupees(data?.stock?.not_selling_value_paise || 0)} stuck in unsold items
                </p>
              </div>
              <Link
                href="/store-admin/stock?filter=not_selling"
                className="text-xs font-bold text-teal-700 hover:underline"
              >
                View all →
              </Link>
            </div>

            {data?.not_selling && data.not_selling.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {data.not_selling.slice(0, 5).map((it: any) => (
                  <div key={it.product_id} className="py-2.5 flex items-center justify-between text-xs">
                    <div className="min-w-0 mr-2">
                      <span className="font-bold text-slate-900 block truncate">{it.name}</span>
                      <span className="text-[11px] text-slate-500">
                        {formatQty(it.on_hand, it.unit)} · no sale in {it.days_no_sale} days
                      </span>
                    </div>
                    <span className="font-bold text-slate-700 shrink-0">
                      {rupees(it.value_at_cost_paise || 0)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 py-6 text-center">
                No dead stock detected in the past 30 days.
              </p>
            )}
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
            <h3 className="font-extrabold text-sm sm:text-base text-slate-900">Online Store</h3>
            <p className="text-xs text-slate-500">
              Customers can order online from your shop at any time.
            </p>
            <a
              href="/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-teal-700 hover:underline pt-2"
            >
              <ExternalLink className="w-3.5 h-3.5" /> View live storefront
            </a>
          </div>
        )}
      </div>

      {/* 5.1 (7) Recent Activity (Last 5 items) */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-extrabold text-sm sm:text-base text-slate-900">Recent Activity</h3>
          {isOwnerOrManager && (
            <Link href="/store-admin/staff" className="text-xs font-bold text-teal-700 hover:underline">
              Staff audit trail →
            </Link>
          )}
        </div>

        {data?.activity && data.activity.length > 0 ? (
          <div className="divide-y divide-slate-100">
            {data.activity.slice(0, 5).map((act: any) => (
              <div key={act.id} className="py-2.5 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5 truncate mr-2">
                  <span className="w-6 h-6 rounded-full bg-slate-100 text-slate-700 font-bold text-[10px] grid place-items-center shrink-0">
                    {(act.actor_name || "S").slice(0, 1).toUpperCase()}
                  </span>
                  <span className="text-slate-800 font-medium truncate">{act.summary}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {act.amount_paise != null && (
                    <span className="font-bold text-slate-900">{rupees(act.amount_paise)}</span>
                  )}
                  <span className="text-[11px] text-slate-400">
                    {new Date(act.created_at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-400 py-4 text-center">No recent activity logged today.</p>
        )}
      </div>

      {/* 5.1 (8) CloseDayPrompt & Evening Summary */}
      {isOwnerOrManager && (
        <div className="p-4 sm:p-5 bg-gradient-to-r from-teal-50 to-slate-50 border border-teal-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h4 className="font-extrabold text-sm sm:text-base text-slate-900">
              {data?.yesterday_closed === false
                ? "Yesterday's cash was not closed"
                : isEvening
                ? "Close today's cash drawer"
                : "Day closing & evening summary"}
            </h4>
            <p className="text-xs text-slate-600 mt-0.5">
              {data?.yesterday_closed === false
                ? "Please close yesterday's drawer so opening cash matches today."
                : "Count drawer notes and coins to verify cash matches counter receipts."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href="/store-admin/money"
              className="h-9 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
            >
              <CalendarCheck className="w-3.5 h-3.5" />
              Close the day
            </Link>

            <button
              type="button"
              onClick={openEveningSummaryWhatsApp}
              className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
            >
              <Share2 className="w-3.5 h-3.5" />
              WhatsApp summary
            </button>
          </div>
        </div>
      )}

      {/* Online Pause Confirmation Dialog */}
      <Dialog open={pauseDialogOpen} onOpenChange={setPauseDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {isOnlinePaused ? "Resume Online Orders" : "Pause Online Orders"}
            </DialogTitle>
            <DialogDescription>
              {isOnlinePaused
                ? "Your online store will resume accepting customer orders immediately."
                : "Customers attempting to place online orders will be shown that the shop is temporarily paused."}
            </DialogDescription>
          </DialogHeader>

          {!isOnlinePaused && (
            <div className="space-y-2 py-2">
              <label className="text-xs font-bold text-slate-700">
                Message to customers (optional)
              </label>
              <Input
                placeholder="e.g. Back at 5 pm, Rush hour at counter..."
                value={pauseNote}
                onChange={(e) => setPauseNote(e.target.value)}
                className="text-xs"
              />
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setPauseDialogOpen(false)}
              disabled={pausing}
            >
              Cancel
            </Button>
            <Button
              onClick={toggleOnlinePause}
              disabled={pausing}
              className={
                isOnlinePaused
                  ? "bg-teal-700 hover:bg-teal-800 text-white font-bold"
                  : "bg-amber-600 hover:bg-amber-700 text-white font-bold"
              }
            >
              {isOnlinePaused ? "Open Shop" : "Pause Online Shop"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
