import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Phone,
  MessageCircle,
  ChevronDown,
  AlertTriangle,
  List,
  LayoutGrid,
  Eye,
  Package,
  ShoppingBag,
  Truck,
  CheckCircle2,
} from "lucide-react";
import { toast } from "sonner";
import { platformApi } from "@/lib/api/platform";
import { useActiveStoreId } from "@/lib/activeStore";
import { useStaffAuth } from "@/contexts/AuthContext";
import { useOrderInbox } from "@/hooks/useOrderInbox";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { OrderCard, STAGE, type StoreOrder } from "@/components/store-admin/orders/OrderCard";
import { OrderDetailsDialog } from "@/components/store-admin/orders/OrderDetailsDialog";
import { rupees } from "@/lib/pricing";

/**
 * Live orders board: one screen that shows every order the shop still has to act on, in the order
 * it has to be handled (new → packing → ready), with a tag on each card instead of tabs.
 * New arrivals slide in highlighted. Finished orders sit in a collapsed "Done today" list.
 */

interface IssueItem {
  id: string;
  order_id: string;
  short_code?: string;
  customer_name?: string;
  customer_phone?: string;
  kind: string;
  message: string;
  status: "open" | "in_progress" | "resolved" | "closed";
  created_at: string;
}

const POLL_MS = 8000;
const NEW_HIGHLIGHT_MS = 20000;

const stageRank = (s: string) =>
  s === "CONFIRMED" || s === "RESERVED" ? 0 : s === "PICKING" ? 1 : s === "READY_FOR_PICKUP" || s === "OUT_FOR_DELIVERY" ? 2 : 3;

const ISSUE_KIND: Record<string, string> = {
  missing_item: "Missing item",
  wrong_item: "Wrong item",
  damaged_item: "Damaged item",
  quality: "Quality",
  late: "Late",
  other: "Problem",
};

const waNumber = (p?: string) => {
  const d = (p || "").replace(/\D/g, "");
  return d.length === 12 && d.startsWith("91") ? d : `91${d.slice(-10)}`;
};

function timeAgo(dateString: string): string {
  const diffMs = Date.now() - new Date(dateString).getTime();
  const diffMins = Math.max(0, Math.floor(diffMs / 60000));
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

function formatPhoneDisplay(phone?: string | null): string {
  if (!phone) return "—";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return phone;
}

export default function StoreOrdersBoard() {
  const storeId = useActiveStoreId();
  const { stores } = useStaffAuth();
  const storeName = stores.find((s) => s.id === storeId)?.name || "our shop";
  const { refresh: refreshInbox, waitingCount } = useOrderInbox();

  const [orders, setOrders] = useState<StoreOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [, setTick] = useState(0);

  const [issues, setIssues] = useState<IssueItem[]>([]);
  const [resolving, setResolving] = useState<IssueItem | null>(null);
  const [resolution, setResolution] = useState("replaced");
  const [resolveNote, setResolveNote] = useState("");
  const [savingIssue, setSavingIssue] = useState(false);

  const [doneOpen, setDoneOpen] = useState(false);
  const [doneOrders, setDoneOrders] = useState<StoreOrder[]>([]);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [selectedOrder, setSelectedOrder] = useState<StoreOrder | null>(null);
  const [stageFilter, setStageFilter] = useState<string | null>(null);
  const [quickFinishOrder, setQuickFinishOrder] = useState<StoreOrder | null>(null);
  const [quickCollectedMode, setQuickCollectedMode] = useState<"cash" | "upi" | "card">("cash");
  const [submittingFinish, setSubmittingFinish] = useState(false);

  const knownIds = useRef<Set<string> | null>(null);

  // ---- data
  const loadActive = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getStoreOrders(storeId, { tab: "active" });
      const list: StoreOrder[] = res.orders || [];
      // highlight orders that weren't on the board at the last refresh
      if (knownIds.current) {
        const fresh = list.filter((o) => !knownIds.current!.has(o.id)).map((o) => o.id);
        if (fresh.length) {
          setNewIds((prev) => new Set(Array.from(prev).concat(fresh)));
          setTimeout(
            () => setNewIds((prev) => new Set(Array.from(prev).filter((id) => !fresh.includes(id)))),
            NEW_HIGHLIGHT_MS
          );
        }
      }
      knownIds.current = new Set(list.map((o) => o.id));
      setOrders(list);
      setSelectedOrder((prev) => (prev ? list.find((o) => o.id === prev.id) || prev : null));
      setUpdatedAt(Date.now());
    } catch (err: any) {
      if (loading) toast.error(err.message || "Couldn't load orders");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  const loadIssues = useCallback(async () => {
    if (!storeId) return;
    try {
      const [open, working] = await Promise.all([
        platformApi.getStoreIssues(storeId, "open"),
        platformApi.getStoreIssues(storeId, "in_progress"),
      ]);
      setIssues([...(open.issues || []), ...(working.issues || [])]);
    } catch {
      /* issues are optional on this screen */
    }
  }, [storeId]);

  const loadDone = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getStoreOrders(storeId, { tab: "done_today" });
      const doneList: StoreOrder[] = res.orders || [];
      setDoneOrders(doneList);
      setSelectedOrder((prev) => (prev ? doneList.find((o) => o.id === prev.id) || prev : null));
    } catch {
      /* ignore */
    }
  }, [storeId]);

  useEffect(() => {
    knownIds.current = null;
    setLoading(true);
    loadActive();
    loadIssues();
    const t = setInterval(() => {
      loadActive();
      loadIssues();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [loadActive, loadIssues]);

  // the global inbox noticed something: refresh right away
  useEffect(() => {
    loadActive();
  }, [waitingCount, loadActive]);

  useEffect(() => {
    if (doneOpen) loadDone();
  }, [doneOpen, loadDone]);

  // keep "7 min ago" labels ticking
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  // ---- actions
  const afterChange = async () => {
    await Promise.all([loadActive(), refreshInbox(), doneOpen ? loadDone() : Promise.resolve()]);
  };

  const handleTransition = async (orderId: string, nextStatus: string, payload: any = {}) => {
    if (!storeId) return;
    try {
      await platformApi.transitionStoreOrder(storeId, orderId, {
        to_status: nextStatus,
        pickup_code: payload.pickup_code,
        collected_mode: payload.collected_mode,
        note: payload.note,
      });
      await afterChange();
    } catch (err: any) {
      toast.error(err.message || "Couldn't update the order");
      throw err;
    }
  };

  const handleCancel = async (orderId: string, reason: string) => {
    if (!storeId) return;
    try {
      await platformApi.cancelStoreOrder(storeId, orderId, reason);
      toast.success("Order cancelled");
      await afterChange();
    } catch (err: any) {
      toast.error(err.message || "Couldn't cancel the order");
      throw err;
    }
  };

  const startIssue = async (iss: IssueItem) => {
    try {
      await platformApi.updateIssue(storeId, iss.id, { status: "in_progress" });
      loadIssues();
    } catch (err: any) {
      toast.error(err.message || "Couldn't update");
    }
  };

  const saveResolution = async () => {
    if (!resolving) return;
    setSavingIssue(true);
    try {
      await platformApi.updateIssue(storeId, resolving.id, {
        status: "resolved",
        resolution,
        store_note: resolveNote.trim() || undefined,
      });
      setResolving(null);
      setResolveNote("");
      loadIssues();
    } catch (err: any) {
      toast.error(err.message || "Couldn't save");
    } finally {
      setSavingIssue(false);
    }
  };

  const handleMarkOrderReady = async (o: StoreOrder) => {
    const isDelivery = (o.fulfillment_type || (o as any).fulfillment) === "delivery";
    const nextStatus = isDelivery ? "OUT_FOR_DELIVERY" : "READY_FOR_PICKUP";
    try {
      await handleTransition(o.id, nextStatus);
      toast.success(
        isDelivery
          ? `Order #${o.short_code} is Out for Delivery!`
          : `Order #${o.short_code} is Ready for Pickup! Customer notified.`
      );
    } catch {
      /* handled in handleTransition */
    }
  };

  const handleMarkOrderFinished = async (o: StoreOrder) => {
    if (o.payment_status === "paid") {
      try {
        await handleTransition(o.id, "COMPLETED");
        toast.success(`Order #${o.short_code} finished! Goods taken & paid.`);
      } catch {
        /* handled */
      }
    } else {
      setQuickFinishOrder(o);
      setQuickCollectedMode((o.collected_mode as any) || "cash");
    }
  };

  const confirmQuickFinish = async () => {
    if (!quickFinishOrder) return;
    setSubmittingFinish(true);
    try {
      await handleTransition(quickFinishOrder.id, "COMPLETED", {
        collected_mode: quickFinishOrder.payment_status !== "paid" ? quickCollectedMode : undefined,
      });
      toast.success(
        `Order #${quickFinishOrder.short_code} finished! Goods handed over & payment collected.`
      );
      setQuickFinishOrder(null);
    } catch {
      /* handled */
    } finally {
      setSubmittingFinish(false);
    }
  };

  // ---- view
  const q = search.trim().toLowerCase();
  const cleanDigits = q.replace(/\D/g, "");
  const matches = (o: StoreOrder) => {
    if (stageFilter) {
      const r = stageRank(o.status);
      if (stageFilter === "new" && r !== 0) return false;
      if (stageFilter === "packing" && r !== 1) return false;
      if (stageFilter === "ready" && r !== 2) return false;
    }
    if (!q) return true;
    const matchCode = (o.short_code || o.id || "").toLowerCase().includes(q);
    const matchName = (o.customer_name || "").toLowerCase().includes(q);
    const orderPhone = (o.customer_phone || "").replace(/\D/g, "");
    const matchPhone = cleanDigits ? orderPhone.includes(cleanDigits) : false;
    const matchItems = (o.items || []).some((it: any) =>
      ((it.product_name || it.name || "") as string).toLowerCase().includes(q)
    );
    return matchCode || matchName || matchPhone || matchItems;
  };

  const queue = useMemo(
    () =>
      orders
        .filter(matches)
        .sort(
          (a, b) =>
            stageRank(a.status) - stageRank(b.status) ||
            new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orders, q, stageFilter]
  );

  const counts = useMemo(() => {
    const c = { new: 0, packing: 0, ready: 0 };
    orders.forEach((o) => {
      const r = stageRank(o.status);
      if (r === 0) c.new++;
      else if (r === 1) c.packing++;
      else if (r === 2) c.ready++;
    });
    return c;
  }, [orders]);

  const secondsAgo = updatedAt ? Math.round((Date.now() - updatedAt) / 1000) : null;

  return (
    <div className="space-y-5">
      {/* Header: live status + counts as tags */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="relative flex h-3 w-3">
            <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 animate-ping" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-500" />
          </span>
          <div>
            <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight leading-none">Live orders</h1>
            <p className="text-xs text-slate-500 mt-1">
              {secondsAgo === null ? "Connecting…" : secondsAgo < 10 ? "Updated just now" : `Updated ${secondsAgo}s ago`}
              {" · "}new orders appear here automatically
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* View Mode Switcher */}
          <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              title="Table view"
              className={`p-1.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-all ${
                viewMode === "table"
                  ? "bg-white shadow-xs text-slate-900"
                  : "text-slate-500 hover:text-slate-700"
              }`}
            >
              <List className="w-4 h-4" />
              <span className="hidden sm:inline">Table</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("cards")}
              title="Cards view"
              className={`p-1.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-all ${
                viewMode === "cards"
                  ? "bg-white shadow-xs text-slate-900"
                  : "text-slate-500 hover:text-slate-700"
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
              <span className="hidden sm:inline">Cards</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setStageFilter((f) => (f === "new" ? null : "new"))}
              className={`px-2.5 py-1 rounded-full cursor-pointer transition-all ${
                stageFilter === "new"
                  ? "ring-2 ring-rose-500 ring-offset-1 bg-rose-600 text-white font-bold"
                  : counts.new
                  ? "bg-rose-600 text-white hover:bg-rose-700"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              {counts.new} new
            </button>
            <button
              type="button"
              onClick={() => setStageFilter((f) => (f === "packing" ? null : "packing"))}
              className={`px-2.5 py-1 rounded-full cursor-pointer transition-all ${
                stageFilter === "packing"
                  ? "ring-2 ring-amber-500 ring-offset-1 bg-amber-500 text-white font-bold"
                  : counts.packing
                  ? "bg-amber-100 text-amber-900 hover:bg-amber-200"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              {counts.packing} packing
            </button>
            <button
              type="button"
              onClick={() => setStageFilter((f) => (f === "ready" ? null : "ready"))}
              className={`px-2.5 py-1 rounded-full cursor-pointer transition-all ${
                stageFilter === "ready"
                  ? "ring-2 ring-emerald-600 ring-offset-1 bg-emerald-700 text-white font-bold"
                  : counts.ready
                  ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                  : "bg-slate-100 text-slate-500"
              }`}
            >
              {counts.ready} ready
            </button>
            {stageFilter && (
              <button
                type="button"
                onClick={() => setStageFilter(null)}
                className="text-xs text-slate-400 hover:text-slate-700 underline ml-1"
              >
                Clear
              </button>
            )}
          </div>

          <div className="relative w-44 sm:w-60">
            <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search phone, name, order #..."
              className="pl-8 h-9 text-xs sm:text-sm bg-white"
            />
          </div>
        </div>
      </div>

      {/* Customer problems (only when there are some) */}
      {issues.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3 space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-900">
            <AlertTriangle className="w-4 h-4" />
            {issues.length} customer problem{issues.length > 1 ? "s" : ""} to sort out
          </div>
          {issues.map((iss) => (
            <div key={iss.id} className="flex flex-col md:flex-row md:items-center gap-2 bg-white rounded-xl border border-amber-100 px-3 py-2">
              <div className="flex-1 min-w-0 text-sm">
                <span className="font-mono font-bold text-slate-900 mr-2">#{iss.short_code || iss.order_id.slice(-4).toUpperCase()}</span>
                <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 mr-2">
                  {ISSUE_KIND[iss.kind] || "Problem"}
                </span>
                {iss.status === "in_progress" && (
                  <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 mr-2">
                    Working on it
                  </span>
                )}
                <span className="text-slate-700">{iss.customer_name || "Customer"}</span>
                <span className="text-slate-500"> · {iss.message}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {iss.customer_phone && (
                  <>
                    <a href={`tel:${iss.customer_phone}`} className="h-8 px-2.5 rounded-lg flex items-center gap-1 text-xs font-semibold border border-slate-200 hover:bg-slate-50">
                      <Phone className="w-3.5 h-3.5" /> Call
                    </a>
                    <a
                      href={`https://wa.me/${waNumber(iss.customer_phone)}?text=${encodeURIComponent(
                        `Namaste ${iss.customer_name || ""}, this is ${storeName} about the problem on your order #${iss.short_code || ""}.`
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-2.5 rounded-lg flex items-center gap-1 text-xs font-semibold border border-slate-200 hover:bg-slate-50"
                    >
                      <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                    </a>
                  </>
                )}
                {iss.status === "open" && (
                  <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => startIssue(iss)}>
                    Start
                  </Button>
                )}
                <Button size="sm" className="h-8 text-xs bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg" onClick={() => setResolving(iss)}>
                  Resolve
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* The queue */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-64 rounded-2xl bg-slate-100 animate-pulse" />
          ))}
        </div>
      ) : queue.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-white py-20 text-center">
          <div className="mx-auto mb-4 relative flex h-4 w-4">
            <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping" />
            <span className="relative inline-flex h-4 w-4 rounded-full bg-emerald-500" />
          </div>
          <p className="text-lg font-bold text-slate-800">{q ? "No matching orders" : "Waiting for orders"}</p>
          <p className="text-sm text-slate-500 mt-1">
            {q ? "Try another order number or name." : "New online orders will pop up here and ring."}
          </p>
        </div>
      ) : viewMode === "table" ? (
        /* Table View (Scrollable) */
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse min-w-[800px]">
              <thead className="bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-3.5 px-4 font-semibold">Order</th>
                  <th className="py-3.5 px-3 font-semibold">Type</th>
                  <th className="py-3.5 px-3 font-semibold">Customer</th>
                  <th className="py-3.5 px-3 font-semibold">Items</th>
                  <th className="py-3.5 px-3 font-semibold text-right">Bill Total</th>
                  <th className="py-3.5 px-4 font-semibold text-center">Action</th>
                  <th className="py-3.5 px-3 font-semibold text-center">Placed</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {queue.map((o) => {
                  const isNew = newIds.has(o.id);
                  const phoneRaw = o.customer_phone?.replace(/\D/g, "");
                  const phoneClean =
                    phoneRaw && phoneRaw.length === 10
                      ? `91${phoneRaw}`
                      : phoneRaw && phoneRaw.length === 12 && phoneRaw.startsWith("91")
                      ? phoneRaw
                      : "";
                  const itemCount = o.items?.length || 0;

                  const isPending =
                    o.status === "CONFIRMED" || o.status === "RESERVED" || o.status === "PICKING";
                  const isReady =
                    o.status === "READY_FOR_PICKUP" || o.status === "OUT_FOR_DELIVERY";

                  return (
                    <tr
                      key={o.id}
                      onClick={() => setSelectedOrder(o)}
                      className={`hover:bg-slate-50/80 cursor-pointer transition-colors group ${
                        isNew ? "bg-rose-50/40" : ""
                      }`}
                    >
                      {/* Order */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          {isNew && (
                            <span className="relative flex h-2 w-2">
                              <span className="absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75 animate-ping" />
                              <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-500" />
                            </span>
                          )}
                          <span className="font-mono text-sm font-bold text-slate-900 group-hover:text-slate-700 transition-colors">
                            #{o.short_code}
                          </span>
                        </div>
                      </td>

                      {/* Type */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-md inline-flex items-center gap-1 bg-slate-100 text-slate-700 border border-slate-200">
                          {(o.fulfillment_type || (o as any).fulfillment) === "delivery" ? (
                            <>
                              <Truck className="w-3 h-3" /> Delivery
                            </>
                          ) : (
                            <>
                              <ShoppingBag className="w-3 h-3" /> Pickup
                            </>
                          )}
                        </span>
                      </td>

                      {/* Customer */}
                      <td className="py-3.5 px-3">
                        <div className="flex items-center justify-between gap-2 max-w-[210px]">
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 truncate">
                              {o.customer_name || "Customer"}
                            </div>
                            <div className="font-mono text-xs text-slate-500 mt-0.5">
                              {formatPhoneDisplay(o.customer_phone)}
                            </div>
                          </div>
                          {phoneRaw && (
                            <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                              <a
                                href={`tel:${phoneRaw}`}
                                title="Call customer"
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 border border-slate-200 transition-colors"
                              >
                                <Phone className="w-3.5 h-3.5" />
                              </a>
                              <a
                                href={`https://wa.me/${phoneClean}?text=${encodeURIComponent(
                                  `Namaste ${o.customer_name || ""}, update on your order #${o.short_code} from ${storeName}.`
                                )}`}
                                target="_blank"
                                rel="noreferrer"
                                title="WhatsApp customer"
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-600 hover:bg-slate-100 border border-slate-200 transition-colors"
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Items (Only item count shown in table) */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className="font-semibold text-slate-800 text-xs">
                          {itemCount} {itemCount === 1 ? "item" : "items"}
                        </span>
                      </td>

                      {/* Bill Total */}
                      <td className="py-3.5 px-3 text-right whitespace-nowrap">
                        <div className="font-display font-bold text-slate-900">
                          {rupees(o.total_paise)}
                        </div>
                      </td>

                      {/* Action Button: Ready / Finish (Monochrome, no sub-heading) */}
                      <td className="py-3 px-4 text-center whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {isPending ? (
                          <Button
                            size="sm"
                            onClick={() => handleMarkOrderReady(o)}
                            className="h-8 px-3.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs gap-1.5 rounded-lg shadow-2xs transition-colors"
                          >
                            <ShoppingBag className="w-3.5 h-3.5" />
                            <span>Mark Ready</span>
                          </Button>
                        ) : isReady ? (
                          <Button
                            size="sm"
                            onClick={() => handleMarkOrderFinished(o)}
                            className="h-8 px-3.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs gap-1.5 rounded-lg shadow-2xs transition-colors"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Mark Finished</span>
                          </Button>
                        ) : (
                          <span className="text-[11px] font-medium text-slate-500 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded-md">
                            Finished
                          </span>
                        )}
                      </td>

                      {/* Placed time */}
                      <td className="py-3.5 px-3 text-center whitespace-nowrap text-xs text-slate-500 font-medium">
                        {timeAgo(o.created_at)}
                      </td>

                      {/* Details button */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setSelectedOrder(o)}
                          className="h-8 px-2.5 text-xs font-semibold text-slate-700 border-slate-200 hover:bg-slate-100 gap-1 rounded-lg"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View</span>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Cards View */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
          {queue.map((o) => (
            <OrderCard
              key={o.id}
              order={o}
              storeName={storeName}
              onTransition={handleTransition}
              onCancel={handleCancel}
              isNew={newIds.has(o.id)}
            />
          ))}
        </div>
      )}

      {/* Done today (collapsed) */}
      <div className="rounded-2xl border border-slate-200 bg-white">
        <button
          type="button"
          onClick={() => setDoneOpen((v) => !v)}
          className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-slate-700"
        >
          <span>Done today{doneOpen ? ` (${doneOrders.length})` : ""}</span>
          <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${doneOpen ? "rotate-180" : ""}`} />
        </button>
        {doneOpen && (
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {doneOrders.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate-400">Nothing finished yet today.</li>}
            {doneOrders.map((o) => (
              <li
                key={o.id}
                onClick={() => setSelectedOrder(o)}
                className="px-4 py-2.5 flex items-center gap-3 text-sm hover:bg-slate-50 cursor-pointer transition-colors"
              >
                <span className="font-mono font-bold text-slate-900 w-16">#{o.short_code}</span>
                <span className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded-full ${STAGE[o.status]?.tag || "bg-slate-100 text-slate-600"}`}>
                  {STAGE[o.status]?.label || o.status}
                </span>
                <span className="flex-1 min-w-0 truncate text-slate-700">{o.customer_name || "Customer"}</span>
                <span className="tabular-nums font-semibold text-slate-900">{rupees(o.total_paise)}</span>
                <span className="text-xs text-slate-400 w-16 text-right">
                  {new Date(o.created_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                </span>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-slate-500">
                  <Eye className="w-3 h-3" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Quick Finish & Collect Modal */}
      <Dialog open={!!quickFinishOrder} onOpenChange={(open) => !open && setQuickFinishOrder(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">
              Mark Finished · #{quickFinishOrder?.short_code}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Confirm that {quickFinishOrder?.customer_name || "customer"} has paid {quickFinishOrder ? rupees(quickFinishOrder.total_paise) : ""} and taken all goods.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            {quickFinishOrder?.payment_status !== "paid" && (
              <div className="space-y-2">
                <span className="text-xs font-bold text-slate-700 block">Payment mode collected</span>
                <div className="grid grid-cols-3 gap-2">
                  {(["cash", "upi", "card"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setQuickCollectedMode(mode)}
                      className={`h-9 rounded-lg font-bold text-xs uppercase border transition-all ${
                        quickCollectedMode === mode
                          ? "bg-slate-900 text-white border-slate-900 shadow-xs"
                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 text-xs text-slate-600 space-y-1.5">
              <div className="flex justify-between">
                <span>Customer:</span>
                <span className="font-semibold text-slate-900">{quickFinishOrder?.customer_name || "Customer"}</span>
              </div>
              <div className="flex justify-between">
                <span>Bill Total:</span>
                <span className="font-bold font-mono text-slate-900">{quickFinishOrder ? rupees(quickFinishOrder.total_paise) : ""}</span>
              </div>
              <div className="flex justify-between">
                <span>Items:</span>
                <span className="text-slate-700">{quickFinishOrder?.items?.length || 1} item(s) handed over</span>
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setQuickFinishOrder(null)}
              disabled={submittingFinish}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={confirmQuickFinish}
              disabled={submittingFinish}
              className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs rounded-lg"
            >
              {submittingFinish ? "Saving…" : "Confirm Finished (Paid & Taken)"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Full Order Details Popup Dialog */}
      <OrderDetailsDialog
        order={selectedOrder}
        open={!!selectedOrder}
        onOpenChange={(open) => !open && setSelectedOrder(null)}
        storeName={storeName}
        onTransition={handleTransition}
        onCancel={handleCancel}
      />

      {/* Resolve a customer problem */}
      <Dialog open={!!resolving} onOpenChange={(open) => !open && setResolving(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Sort out #{resolving?.short_code}</DialogTitle>
            <DialogDescription>Talk to the customer first, then note what you did.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="flex flex-wrap gap-2">
              {[
                ["replaced", "Replaced item"],
                ["delivered_missing", "Gave missing item"],
                ["apology", "Explained / apologised"],
                ["not_valid", "Not a real problem"],
                ["other", "Other"],
              ].map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setResolution(v)}
                  className={`h-8 px-3 rounded-full text-xs border ${
                    resolution === v ? "bg-slate-900 text-white border-slate-900" : "border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <Textarea
              rows={3}
              maxLength={1000}
              value={resolveNote}
              onChange={(e) => setResolveNote(e.target.value)}
              placeholder="Note (optional)"
              className="text-sm resize-none"
            />
            <p className="text-[11px] text-slate-500">
              This doesn't change stock. If you gave goods, record it with Stock → Fix stock.
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setResolving(null)} disabled={savingIssue}>
              Cancel
            </Button>
            <Button onClick={saveResolution} disabled={savingIssue} className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs rounded-lg">
              {savingIssue ? "Saving…" : "Mark sorted"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
