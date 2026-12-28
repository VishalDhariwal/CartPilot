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
  PieChart as LucidePieChart,
  Truck,
  PackagePlus,
  Building2,
  Plus,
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
import { Isometric3DPieChart, ISOMETRIC_PIE_COLORS } from "@/components/store-admin/Isometric3DPieChart";

function compactName(name: string): string {
  if (!name) return "";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) {
    return parts[0].length > 10 ? `${parts[0].slice(0, 8)}...` : parts[0];
  }
  const candidate = `${parts[0]} ${parts[1]}`;
  return candidate.length > 11 ? `${candidate.slice(0, 10)}...` : `${candidate}...`;
}

function formatActionItemText(text?: string): string {
  if (!text) return "";
  return text.replace(/(\d+)\s*min/g, (match, p1) => {
    const m = parseInt(p1, 10);
    if (m >= 60) {
      const hours = Math.floor(m / 60);
      const remM = m % 60;
      if (hours < 24) {
        return remM ? `${hours}h ${remM}m` : `${hours}h`;
      }
      const days = Math.floor(hours / 24);
      const remH = hours % 24;
      return remH ? `${days}d ${remH}h` : `${days}d`;
    }
    return match;
  });
}

export type ActionTag = "View" | "Resolve" | "Approve" | "Buy" | "Pay";

export function getActionTag(item: any): ActionTag {
  const explicit = (item?.button_text || "").trim().toLowerCase();
  if (
    explicit === "view" ||
    explicit === "view orders" ||
    explicit === "view stock" ||
    explicit === "check bills"
  ) {
    return "View";
  }
  if (
    explicit === "resolve" ||
    explicit === "call" ||
    explicit === "fix bills" ||
    explicit === "fix stock" ||
    explicit === "close the day"
  ) {
    return "Resolve";
  }
  if (explicit === "approve" || explicit === "review") {
    return "Approve";
  }
  if (explicit === "buy" || explicit === "shopping list") {
    return "Buy";
  }
  if (explicit === "pay" || explicit === "supplier dues") {
    return "Pay";
  }

  switch (item?.kind) {
    case "orders_waiting":
    case "flagged_bills":
    case "expiring_stock":
      return "View";

    case "pickup_uncollected":
    case "order_issue":
    case "negative_stock":
    case "offline_failed":
    case "yesterday_unclosed":
      return "Resolve";

    case "pending_approvals":
      return "Approve";

    case "running_out":
    case "buying":
      return "Buy";

    case "supplier_due":
      return "Pay";

    default: {
      const text = (item?.text || "").toLowerCase();
      if (text.includes("due") || text.includes("pay") || text.includes("overdue")) return "Pay";
      if (text.includes("approval") || text.includes("need your ok") || text.includes("refund")) return "Approve";
      if (text.includes("running out") || text.includes("buy") || text.includes("stockout") || text.includes("shopping")) return "Buy";
      if (text.includes("report") || text.includes("issue") || text.includes("negative") || text.includes("uncollected") || text.includes("didn't save") || text.includes("discrepancy")) return "Resolve";
      return "View";
    }
  }
}

export default function TodayPage() {
  const storeId = useActiveStoreId();
  const { staff, stores } = useStaffAuth();
  const activeStore = stores.find((s) => s.id === storeId);
  const role = activeStore?.role;
  const isOwnerOrManager = hasRole(role, "manager");
  const [, setLocation] = useLocation();

  const { isOnline, pendingCount, failedCount } = useOfflineSync(storeId);
  const { waitingCount } = useOrderInbox();

  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [pauseDialogOpen, setPauseDialogOpen] = useState(false);
  const [pauseNote, setPauseNote] = useState("");
  const [pausing, setPausing] = useState(false);
  const [activePieIndex, setActivePieIndex] = useState<number | null>(null);

  // Purchase Order Quick-Placement Dialog State
  const [poDialogOpen, setPoDialogOpen] = useState(false);
  const [selectedPoItem, setSelectedPoItem] = useState<any>(null);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [poForm, setPoForm] = useState<{
    supplier_id: string;
    order_qty: number;
    unit_cost_rupees: number;
    expected_delivery_date: string;
    notes: string;
  }>({
    supplier_id: "",
    order_qty: 10,
    unit_cost_rupees: 0,
    expected_delivery_date: "",
    notes: "",
  });
  const [savingPo, setSavingPo] = useState(false);
  const [issuingPo, setIssuingPo] = useState(false);
  const [recentPo, setRecentPo] = useState<{
    po_number: string;
    supplier_name: string;
    product_name: string;
    qty: number;
    unit?: string;
  } | null>(null);

  const loadTodayData = useCallback(async (refresh = false) => {
    if (!storeId) return;
    try {
      const res = await platformApi.getToday(storeId, refresh);
      setData(res);
    } catch (err: any) {
      toast.error(err.message || "Failed to load today's dashboard");
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    if (!storeId || !isOwnerOrManager) {
      setSuppliers([]);
      return;
    }
    platformApi
      .getSuppliers(storeId)
      .then((res: any) => {
        setSuppliers(res?.suppliers || (Array.isArray(res) ? res : []));
      })
      .catch(() => setSuppliers([]));
  }, [storeId, isOwnerOrManager]);

  const handleOpenPoModal = (item: any) => {
    setSelectedPoItem(item);
    const leadDays = item.supplier_lead_time_days || 3;
    const expDate = new Date();
    expDate.setDate(expDate.getDate() + leadDays);
    const dateStr = expDate.toISOString().slice(0, 10);

    const costPaise = item.cost_paise || 0;
    const costRupees = costPaise > 0 ? Number((costPaise / 100).toFixed(2)) : 0;
    const initialQty = item.suggested_order_qty || 10;
    const matchedSup = suppliers.find((s) => s.id === item.supplier_id);
    const defaultSupId = matchedSup?.id || item.supplier_id || (suppliers[0]?.id || "");

    setPoForm({
      supplier_id: defaultSupId,
      order_qty: initialQty,
      unit_cost_rupees: costRupees,
      expected_delivery_date: dateStr,
      notes: `Restock for ${item.name}`,
    });
    setPoDialogOpen(true);
  };

  const handleSaveDraftPo = async () => {
    if (!storeId || !selectedPoItem) return;
    if (!poForm.supplier_id) {
      toast.error("Please select a supplier");
      return;
    }
    if (poForm.order_qty <= 0) {
      toast.error("Quantity must be greater than 0");
      return;
    }
    setSavingPo(true);
    try {
      const payload = {
        supplier_id: poForm.supplier_id,
        expected_delivery_date: poForm.expected_delivery_date || null,
        notes: poForm.notes || undefined,
        items: [
          {
            product_id: selectedPoItem.product_id,
            order_qty: Number(poForm.order_qty),
            unit_cost_paise: Math.round(Number(poForm.unit_cost_rupees) * 100),
            cost_unit_qty: selectedPoItem.cost_unit_qty || 1,
            unit: selectedPoItem.unit,
          },
        ],
      };
      const res = await platformApi.createPurchaseOrder(storeId, payload);
      const poNum = res?.purchase_order?.po_number || "Draft";
      const sup = suppliers.find((s) => s.id === poForm.supplier_id);
      const supName = sup?.name || selectedPoItem.supplier_name || "Supplier";
      toast.success(`Purchase Order ${poNum} created as draft!`);
      setRecentPo({
        po_number: poNum,
        supplier_name: supName,
        product_name: selectedPoItem.name,
        qty: Number(poForm.order_qty),
        unit: selectedPoItem.unit,
      });
      setPoDialogOpen(false);
      loadTodayData(true);
    } catch (err: any) {
      toast.error(err.message || "Failed to create purchase order");
    } finally {
      setSavingPo(false);
    }
  };

  const handlePlacePo = async () => {
    if (!storeId || !selectedPoItem) return;
    if (!poForm.supplier_id) {
      toast.error("Please select a supplier");
      return;
    }
    if (poForm.order_qty <= 0) {
      toast.error("Quantity must be greater than 0");
      return;
    }
    setIssuingPo(true);
    try {
      const payload = {
        supplier_id: poForm.supplier_id,
        expected_delivery_date: poForm.expected_delivery_date || null,
        notes: poForm.notes || undefined,
        items: [
          {
            product_id: selectedPoItem.product_id,
            order_qty: Number(poForm.order_qty),
            unit_cost_paise: Math.round(Number(poForm.unit_cost_rupees) * 100),
            cost_unit_qty: selectedPoItem.cost_unit_qty || 1,
            unit: selectedPoItem.unit,
          },
        ],
      };
      const res = await platformApi.createPurchaseOrder(storeId, payload);
      const poId = res?.purchase_order?.id;
      const poNum = res?.purchase_order?.po_number || "";
      if (poId) {
        await platformApi.issuePurchaseOrder(storeId, poId);
      }
      const sup = suppliers.find((s) => s.id === poForm.supplier_id);
      const supName = sup?.name || selectedPoItem.supplier_name || "Supplier";
      toast.success(`Purchase Order ${poNum} placed and issued to ${supName}!`);
      setRecentPo({
        po_number: poNum,
        supplier_name: supName,
        product_name: selectedPoItem.name,
        qty: Number(poForm.order_qty),
        unit: selectedPoItem.unit,
      });
      setPoDialogOpen(false);
      loadTodayData(true);
    } catch (err: any) {
      toast.error(err.message || "Failed to place purchase order");
    } finally {
      setIssuingPo(false);
    }
  };

  useEffect(() => {
    loadTodayData();
    const timer = setInterval(loadTodayData, 30000);
    return () => clearInterval(timer);
  }, [loadTodayData, waitingCount]);

  const canSeeMoney = data?.viewer?.can_see_money ?? hasRole(role, "manager");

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
  // Note: Short / low-stock items are intentionally excluded as they have their own dedicated "Running out soon" table below.
  const fullNeedsYou = React.useMemo(() => {
    const list = [...(data?.needs_you || [])].filter(
      (it: any) => it.kind !== "running_out" && it.kind !== "yesterday_unclosed"
    );
    if (failedCount > 0) {
      list.unshift({
        kind: "offline_failed",
        severity: "red",
        text: `${failedCount} offline bill${failedCount > 1 ? "s" : ""} didn't save`,
        link: "/store-admin/pos?failed=1",
        button_text: "Resolve",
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
                <Wifi className="w-3.5 h-3.5 text-emerald-600" /> Online
              </>
            ) : (
              <>
                <WifiOff className="w-3.5 h-3.5 text-amber-600" /> Offline
              </>
            )}
          </span>
        </div>
      </div>

      {/* 5.1 (2) TodayTiles — Asymmetric Bento Grid (Max 4 tiles, preserving role rules) */}
      <div className="grid grid-cols-2 lg:grid-cols-12 gap-3 sm:gap-4 items-stretch">
        {/* Featured Hero Tile (col-span-5): Sales today (or Bills today for operational staff) */}
        {canSeeMoney ? (
          <Link
            href="/store-admin/sales"
            className="col-span-2 lg:col-span-5 bg-[#115e59] hover:bg-[#0f514d] text-white rounded-2xl p-5 sm:p-6 shadow-sm transition-all flex flex-col justify-between gap-4 group relative overflow-hidden"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-xs font-semibold text-teal-100/90 block">
                  Sales today
                </span>
                <div className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight mt-1 tabular-nums">
                  {rupees(data?.today?.sales_paise ?? 0)}
                </div>
              </div>
              <div className="w-11 h-11 rounded-2xl bg-white/15 border border-white/20 flex items-center justify-center shrink-0 shadow-[inset_0_1px_1px_rgba(255,255,255,0.28)]">
                <TrendingUp className="w-5 h-5 text-amber-300" />
              </div>
            </div>
            <div className="flex items-center justify-between text-xs font-semibold text-teal-100 pt-2 border-t border-white/15">
              <span>{data?.today?.bills ?? 0} bills recorded today</span>
              <span className="inline-flex items-center gap-1 group-hover:translate-x-0.5 transition-transform">
                Sales <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </Link>
        ) : (
          <Link
            href="/store-admin/pos"
            className="col-span-2 lg:col-span-5 bg-[#115e59] hover:bg-[#0f514d] text-white rounded-2xl p-5 sm:p-6 shadow-sm transition-all flex flex-col justify-between gap-4 group relative overflow-hidden"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-xs font-semibold text-teal-100/90 block">
                  Bills today
                </span>
                <div className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight mt-1 tabular-nums">
                  {data?.today?.bills ?? 0}
                </div>
              </div>
              <div className="w-11 h-11 rounded-2xl bg-white/15 border border-white/20 flex items-center justify-center shrink-0 shadow-[inset_0_1px_1px_rgba(255,255,255,0.28)]">
                <CalendarCheck className="w-5 h-5 text-amber-300" />
              </div>
            </div>
            <div className="flex items-center justify-between text-xs font-semibold text-teal-100 pt-2 border-t border-white/15">
              <span>Open counter billing</span>
              <span className="inline-flex items-center gap-1 group-hover:translate-x-0.5 transition-transform">
                Billing <ArrowRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </Link>
        )}

        {/* Companion 3-Tile Bento Cluster (col-span-7) */}
        <div className="col-span-2 lg:col-span-7 grid grid-cols-3 gap-3 sm:gap-4">
          {/* Tile 2: Bills today (managers/money-enabled) OR Completed today (operational staff) */}
          {canSeeMoney ? (
            <Link
              href="/store-admin/sales"
              className="bg-white border border-slate-200 hover:border-teal-500 rounded-2xl p-4 sm:p-5 shadow-sm transition-all flex flex-col justify-between group"
            >
              <div className="w-8 h-8 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-700 shadow-[inset_0_1px_2px_rgba(255,255,255,0.9),0_4px_10px_-3px_rgba(15,118,110,0.16)]">
                <CalendarCheck className="w-4 h-4" />
              </div>
              <div className="mt-3">
                <span className="text-[11px] sm:text-xs font-semibold text-slate-500 block group-hover:text-teal-700">
                  Bills today
                </span>
                <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-0.5 tabular-nums">
                  {data?.today?.bills ?? 0}
                </div>
              </div>
            </Link>
          ) : (
            <Link
              href="/store-admin/orders"
              className="bg-white border border-slate-200 hover:border-teal-500 rounded-2xl p-4 sm:p-5 shadow-sm transition-all flex flex-col justify-between group"
            >
              <div className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-700 shadow-[inset_0_1px_2px_rgba(255,255,255,0.9),0_4px_10px_-3px_rgba(5,150,105,0.16)]">
                <CheckCircle2 className="w-4 h-4" />
              </div>
              <div className="mt-3">
                <span className="text-[11px] sm:text-xs font-semibold text-slate-500 block group-hover:text-teal-700">
                  Completed
                </span>
                <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-0.5 tabular-nums">
                  {data?.orders?.done_today ?? 0}
                </div>
              </div>
            </Link>
          )}

          {/* Tile 3: Online orders */}
          {(() => {
            const onlineNotReadyCount =
              data?.orders?.not_ready ?? ((data?.orders?.waiting || 0) + (data?.orders?.packing || 0));
            return (
              <Link
                href="/store-admin/orders"
                className={`rounded-2xl p-4 sm:p-5 shadow-sm transition-all flex flex-col justify-between group border ${
                  onlineNotReadyCount > 0
                    ? "bg-rose-50/40 border-rose-200 hover:border-rose-400"
                    : "bg-white border-slate-200 hover:border-teal-500"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div
                    className={`w-8 h-8 rounded-xl border flex items-center justify-center shadow-[inset_0_1px_2px_rgba(255,255,255,0.9),0_4px_10px_-3px_rgba(225,29,72,0.14)] ${
                      onlineNotReadyCount > 0
                        ? "bg-rose-100/80 border-rose-200 text-rose-700"
                        : "bg-slate-100 border-slate-200/70 text-slate-600"
                    }`}
                  >
                    <ShoppingBag className="w-4 h-4" />
                  </div>
                  {onlineNotReadyCount > 0 && (
                    <span className="w-2 h-2 rounded-full bg-rose-600 animate-pulse" />
                  )}
                </div>
                <div className="mt-3">
                  <span className="text-[11px] sm:text-xs font-semibold text-slate-500 block group-hover:text-teal-700">
                    Online orders
                  </span>
                  <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-0.5 tabular-nums">
                    {onlineNotReadyCount}
                  </div>
                </div>
              </Link>
            );
          })()}

          {/* Tile 4: Stock alerts */}
          {(() => {
            const stockAlertCount = (data?.stock?.low || 0) + (data?.stock?.out || 0);
            return (
              <Link
                href="/store-admin/stock?filter=low"
                className={`rounded-2xl p-4 sm:p-5 shadow-sm transition-all flex flex-col justify-between group border ${
                  stockAlertCount > 0
                    ? "bg-amber-50/40 border-amber-200 hover:border-amber-400"
                    : "bg-white border-slate-200 hover:border-teal-500"
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-xl border flex items-center justify-center shadow-[inset_0_1px_2px_rgba(255,255,255,0.9),0_4px_10px_-3px_rgba(217,119,6,0.16)] ${
                    stockAlertCount > 0
                      ? "bg-amber-100/80 border-amber-200 text-amber-700"
                      : "bg-slate-100 border-slate-200/70 text-slate-600"
                  }`}
                >
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div className="mt-3">
                  <span className="text-[11px] sm:text-xs font-semibold text-slate-500 block group-hover:text-teal-700">
                    Stock alerts
                  </span>
                  <div className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-0.5 tabular-nums">
                    {stockAlertCount}
                  </div>
                </div>
              </Link>
            );
          })()}
        </div>
      </div>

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
                        {formatActionItemText(item.text)}
                      </p>
                      {item.meta?.details && (
                        <p className="text-[11px] text-slate-500 mt-0.5">{item.meta.details}</p>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 pl-4 sm:pl-0">
                    {item.kind === "running_out" ? (
                      <button
                        type="button"
                        onClick={() => {
                          const cand =
                            (data?.running_out || []).find((r: any) => r.product_id === item.meta?.product_id) ||
                            item.meta?.product;
                          if (cand) {
                            handleOpenPoModal(cand);
                          } else {
                            setLocation(item.link || "/store-admin/buying");
                          }
                        }}
                        className="w-32 h-8 px-3 rounded-xl bg-teal-700 hover:bg-teal-800 !text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs transition-all active:scale-95 cursor-pointer"
                      >
                        <span className="!text-white truncate">Buy</span>
                        <ArrowRight className="w-3.5 h-3.5 shrink-0 !text-white" />
                      </button>
                    ) : item.link ? (
                      <Link
                        href={item.link}
                        className={`w-32 h-8 px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs transition-all active:scale-95 ${
                          isRed
                            ? "bg-rose-600 hover:bg-rose-700 !text-white"
                            : "bg-teal-700 hover:bg-teal-800 !text-white"
                        }`}
                      >
                        <span className="!text-white truncate">{getActionTag(item)}</span>
                        <ArrowRight className="w-3.5 h-3.5 shrink-0 !text-white" />
                      </Link>
                    ) : null}
                  </div>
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

      {/* Recent PO Placed Confirmation Banner */}
      {recentPo && (
        <div className="bg-emerald-50 border border-emerald-200/90 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-600 flex items-center justify-center text-white shrink-0 shadow-xs">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-bold text-emerald-950 flex items-center gap-2">
                <span>Purchase Order {recentPo.po_number} Placed!</span>
                <span className="bg-emerald-200/80 text-emerald-900 text-[10px] px-2 py-0.5 rounded-full font-extrabold">Active</span>
              </div>
              <div className="text-[11px] text-emerald-800">
                {recentPo.qty} {recentPo.unit || "units"} of <span className="font-semibold">{recentPo.product_name}</span> ordered from <span className="font-semibold">{recentPo.supplier_name}</span>.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/store-admin/buying"
              className="text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 rounded-lg flex items-center gap-1 transition-colors shadow-2xs"
            >
              <span>View in Purchase</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
            <button
              type="button"
              onClick={() => setRecentPo(null)}
              className="text-emerald-700 hover:text-emerald-900 text-xs px-2 py-1 font-semibold cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* 5.1 (6) Running out and Top selling — Asymmetric Bento Split */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-4">
        {/* Running Out */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-extrabold text-sm sm:text-base text-slate-900">
              Running out soon
            </h3>
            {isOwnerOrManager ? (
              <Link
                href="/store-admin/buying"
                className="text-xs font-bold text-teal-700 hover:underline"
              >
                Make shopping list →
              </Link>
            ) : (
              <Link
                href="/store-admin/stock?filter=low"
                className="text-xs font-bold text-teal-700 hover:underline"
              >
                View stock →
              </Link>
            )}
          </div>

          {(() => {
            const list = (data?.running_out || []).filter((it: any) => (it.open_po_qty || 0) <= 0);
            return list.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {list.slice(0, 5).map((it: any) => (
                  <div
                    key={it.product_id}
                    onClick={() =>
                      isOwnerOrManager
                        ? handleOpenPoModal(it)
                        : setLocation("/store-admin/stock?filter=low")
                    }
                    className="py-2.5 px-2 -mx-2 rounded-xl flex items-center justify-between text-xs hover:bg-slate-50 transition-colors cursor-pointer group"
                    title={isOwnerOrManager ? "Click to create and place purchase order" : "View low stock items"}
                  >
                    <div className="min-w-0 mr-2 flex-1">
                      <span className="font-bold text-slate-900 block truncate group-hover:text-teal-700 transition-colors">
                        {it.name}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {formatQty(it.on_hand, it.unit)} left · sells ~{formatQty(it.per_day, it.unit)}/day
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-extrabold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full">
                        {it.days_left != null ? `~${Number(it.days_left).toFixed(1)} days` : "Low"}
                      </span>
                      {isOwnerOrManager && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenPoModal(it);
                          }}
                          className="px-2 py-1 rounded-lg bg-teal-50 group-hover:bg-teal-700 text-teal-800 group-hover:text-white font-bold text-[11px] border border-teal-200 group-hover:border-teal-700 transition-all flex items-center gap-1 cursor-pointer shadow-2xs"
                        >
                          <PackagePlus className="w-3.5 h-3.5" />
                          <span>Order</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 py-6 text-center">
                All fast-selling items have healthy stock levels.
              </p>
            );
          })()}
        </div>

        {/* Top selling items today with Interactive Zooming Pie Chart */}
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3 flex flex-col justify-between">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-teal-50 border border-teal-200/60 flex items-center justify-center text-teal-700">
                <LucidePieChart className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-extrabold text-sm sm:text-base text-slate-900 leading-tight">
                  Top selling items today
                </h3>
                <p className="text-[11px] text-slate-500">
                  {data?.top_selling_today && data.top_selling_today.length > 0
                    ? canSeeMoney
                      ? `Top ${data.top_selling_today.length} gross sales today`
                      : `Top ${data.top_selling_today.length} fast-moving items (by qty)`
                    : "No sales recorded yet today"}
                </p>
              </div>
            </div>
            {canSeeMoney && (
              <Link
                href="/store-admin/sales"
                className="text-xs font-bold text-teal-700 hover:underline"
              >
                Sales details →
              </Link>
            )}
          </div>

          {data?.top_selling_today && data.top_selling_today.length > 0 ? (
            (() => {
              const items = data.top_selling_today;

              return (
                <div className="flex flex-col items-center w-full flex-1 justify-between">
                  {/* Dominant 3D Isometric Pie Chart covering ~80% of space */}
                  <div className="w-full flex-1 flex items-center justify-center min-h-[230px]">
                    <Isometric3DPieChart
                      items={items}
                      canSeeMoney={canSeeMoney}
                      activeIndex={activePieIndex}
                      onHover={setActivePieIndex}
                    />
                  </div>

                  {/* Compact Bottom Items List (Very small text & price, reduced words with ...) */}
                  <div className="w-full flex flex-wrap items-center justify-center gap-1.5 pt-2 border-t border-slate-100 select-none">
                    {items.map((it: any, index: number) => {
                      const isHovered = activePieIndex === index;
                      const color = ISOMETRIC_PIE_COLORS[index % ISOMETRIC_PIE_COLORS.length];
                      const shortTitle = compactName(it.name);

                      return (
                        <button
                          key={it.name + index}
                          type="button"
                          onMouseEnter={() => setActivePieIndex(index)}
                          onMouseLeave={() => setActivePieIndex(null)}
                          className={`px-2 py-0.5 rounded-md flex items-center gap-1.5 transition-all duration-150 border text-[10px] leading-tight cursor-pointer ${
                            isHovered
                              ? "bg-slate-900 border-slate-900 text-white shadow-sm scale-105"
                              : "bg-slate-50 border-slate-200/80 text-slate-600 hover:bg-slate-100 hover:border-slate-300"
                          }`}
                          title={`${it.name} - ${canSeeMoney && it.gross_sales_paise != null ? `${rupees(it.gross_sales_paise)} (${it.qty} sold)` : `${it.qty} sold`}`}
                        >
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: color.top }}
                          />
                          <span className="font-semibold">{shortTitle}</span>
                          {canSeeMoney && it.gross_sales_paise != null && (
                            <span
                              className={`font-mono text-[9.5px] ${
                                isHovered ? "text-emerald-400 font-bold" : "text-slate-400 font-medium"
                              }`}
                            >
                              {rupees(it.gross_sales_paise)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()
          ) : (
            <div className="py-7 px-4 flex flex-col items-center justify-center text-center">
              <div className="w-10 h-10 rounded-full bg-slate-50 border border-slate-200 flex items-center justify-center text-slate-400 mb-2">
                <TrendingUp className="w-4 h-4 text-slate-400" />
              </div>
              <p className="text-xs font-bold text-slate-700">No sales recorded yet today</p>
              <p className="text-[11px] text-slate-400 max-w-xs mt-0.5">
                Counter and online orders will automatically update this chart with your top grossing items.
              </p>
            </div>
          )}
        </div>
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
                  {canSeeMoney && act.amount_paise != null && (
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
              Daily sales & evening summary
            </h4>
            <p className="text-xs text-slate-600 mt-0.5">
              Review today's total revenue, payment mode breakdown, and share evening WhatsApp summary.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href="/store-admin/sales"
              className="h-9 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
            >
              <TrendingUp className="w-3.5 h-3.5" />
              View sales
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

      {/* Quick Create & Place Purchase Order Dialog */}
      <Dialog open={poDialogOpen} onOpenChange={setPoDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-teal-50 border border-teal-200/80 text-teal-700 flex items-center justify-center shrink-0">
                <PackagePlus className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-base font-bold text-slate-900">
                  New Purchase Order
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-500 truncate">
                  Edit restock quantities, cost, and place PO directly with supplier.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {selectedPoItem && (
            <div className="space-y-4 py-2 text-xs">
              {/* Product Brief Card */}
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-extrabold text-sm text-slate-900 truncate">
                    {selectedPoItem.name}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                    <span>In stock: <strong className="text-slate-800">{formatQty(selectedPoItem.on_hand, selectedPoItem.unit)}</strong></span>
                    <span>·</span>
                    <span>Velocity: <strong className="text-slate-800">~{formatQty(selectedPoItem.per_day, selectedPoItem.unit)}/day</strong></span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <span className="font-extrabold text-rose-700 bg-rose-100/70 border border-rose-200 px-2 py-0.5 rounded-full text-[11px] block">
                    {selectedPoItem.days_left != null ? `~${Number(selectedPoItem.days_left).toFixed(1)} days left` : "Low Stock"}
                  </span>
                  {selectedPoItem.suggested_order_qty && (
                    <span className="text-[10px] text-teal-700 font-semibold block mt-1">
                      Target: +{selectedPoItem.suggested_order_qty} {selectedPoItem.unit || "pcs"}
                    </span>
                  )}
                </div>
              </div>

              {/* Supplier Selection */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  <span>Supplier / Vendor</span>
                </label>
                <select
                  value={poForm.supplier_id}
                  onChange={(e) => setPoForm((prev) => ({ ...prev, supplier_id: e.target.value }))}
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:border-transparent cursor-pointer"
                >
                  {suppliers.length === 0 && (
                    <option value="">No suppliers configured</option>
                  )}
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.contact_person ? `(${s.contact_person})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Order Quantity with quick presets */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700">
                    Order Quantity ({selectedPoItem.unit || "pcs"})
                  </label>
                  <div className="flex items-center gap-1">
                    {[5, 10, 25, 50].map((inc) => (
                      <button
                        key={inc}
                        type="button"
                        onClick={() =>
                          setPoForm((prev) => ({
                            ...prev,
                            order_qty: Math.max(1, Number(prev.order_qty || 0) + inc),
                          }))
                        }
                        className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-teal-50 hover:text-teal-800 text-[10px] font-semibold text-slate-600 border border-slate-200 transition-colors cursor-pointer"
                      >
                        +{inc}
                      </button>
                    ))}
                  </div>
                </div>
                <Input
                  type="number"
                  min="1"
                  step="1"
                  value={poForm.order_qty || ""}
                  onChange={(e) =>
                    setPoForm((prev) => ({
                      ...prev,
                      order_qty: Math.max(0, parseInt(e.target.value, 10) || 0),
                    }))
                  }
                  className="text-xs h-9 font-semibold"
                />
              </div>

              {/* Unit Cost & Total Value */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Unit Cost Price (₹)
                  </label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={poForm.unit_cost_rupees || ""}
                    onChange={(e) =>
                      setPoForm((prev) => ({
                        ...prev,
                        unit_cost_rupees: Math.max(0, parseFloat(e.target.value) || 0),
                      }))
                    }
                    className="text-xs h-9 font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Total Estimated Cost
                  </label>
                  <div className="h-9 px-3 rounded-lg bg-teal-50/70 border border-teal-200/80 flex items-center font-mono font-bold text-teal-900 text-xs">
                    ₹{(Number(poForm.order_qty || 0) * Number(poForm.unit_cost_rupees || 0)).toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </div>
                </div>
              </div>

              {/* Expected Delivery Date & Notes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    Expected Delivery Date
                  </label>
                  <Input
                    type="date"
                    value={poForm.expected_delivery_date}
                    onChange={(e) =>
                      setPoForm((prev) => ({ ...prev, expected_delivery_date: e.target.value }))
                    }
                    className="text-xs h-9"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">
                    PO Notes / Ref
                  </label>
                  <Input
                    type="text"
                    placeholder="e.g. Urgent restock"
                    value={poForm.notes}
                    onChange={(e) =>
                      setPoForm((prev) => ({ ...prev, notes: e.target.value }))
                    }
                    className="text-xs h-9"
                  />
                </div>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-2 pt-2 border-t border-slate-100">
            <Button
              variant="outline"
              onClick={() => setPoDialogOpen(false)}
              disabled={savingPo || issuingPo}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              variant="outline"
              onClick={handleSaveDraftPo}
              disabled={savingPo || issuingPo}
              className="text-xs font-bold border-slate-300 hover:bg-slate-50"
            >
              {savingPo ? "Saving..." : "Save Draft PO"}
            </Button>
            <Button
              onClick={handlePlacePo}
              disabled={savingPo || issuingPo}
              className="bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm"
            >
              <Truck className="w-3.5 h-3.5" />
              <span>{issuingPo ? "Placing..." : "Place Purchase Order"}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
