import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Phone,
  MessageCircle,
  AlertTriangle,
  Eye,
  Package,
  ShoppingBag,
  Truck,
  CheckCircle2,
  Clock,
  RotateCw,
  X,
  CreditCard,
  Banknote,
  Inbox,
  Check,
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
import { STAGE, type StoreOrder } from "@/components/store-admin/orders/OrderCard";
import { OrderDetailsDialog } from "@/components/store-admin/orders/OrderDetailsDialog";
import { rupees } from "@/lib/pricing";

/**
 * Live orders board: one high-density, real-time screen that shows every order
 * the store needs to act on (new → packing → ready), with clear action controls,
 * instant WhatsApp/phone customer links, and a historical previous orders ledger.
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

const isOrderReady = (s: string) =>
  s === "READY_FOR_PICKUP" || s === "OUT_FOR_DELIVERY";

const stageRank = (s: string) => (isOrderReady(s) ? 1 : 0);

const ISSUE_KIND: Record<string, string> = {
  missing_item: "Missing Item",
  wrong_item: "Wrong Item",
  damaged_item: "Damaged Item",
  quality: "Quality Issue",
  late: "Late Delivery",
  other: "Customer Note",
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

  const [selectedOrder, setSelectedOrder] = useState<StoreOrder | null>(null);
  const [stageFilter, setStageFilter] = useState<"new" | "ready" | null>(null);
  const [livePage, setLivePage] = useState(1);
  const [liveLimit] = useState(10);
  const [quickFinishOrder, setQuickFinishOrder] = useState<StoreOrder | null>(null);
  const [quickCollectedMode, setQuickCollectedMode] = useState<"cash" | "upi" | "card">("cash");
  const [submittingFinish, setSubmittingFinish] = useState(false);

  // Completed / previous orders table state
  const [completedOrders, setCompletedOrders] = useState<StoreOrder[]>([]);
  const [completedTotal, setCompletedTotal] = useState(0);
  const [completedLoading, setCompletedLoading] = useState(false);
  const [completedPage, setCompletedPage] = useState(1);
  const [completedLimit] = useState(10);
  const [completedSearch, setCompletedSearch] = useState("");
  const [debouncedCompletedSearch, setDebouncedCompletedSearch] = useState("");

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const knownIds = useRef<Set<string> | null>(null);

  // Keyboard shortcut to focus search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // ---- data
  const loadActive = useCallback(async (isInitial = false) => {
    if (!storeId) return;
    if (isInitial) setLoading(true);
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
      if (isInitial) toast.error(err.message || "Couldn't load orders");
    } finally {
      if (isInitial) setLoading(false);
    }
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

  const prevSearchRef = useRef(completedSearch);
  useEffect(() => {
    if (prevSearchRef.current === completedSearch && debouncedCompletedSearch === completedSearch.trim()) return;
    const t = setTimeout(() => {
      prevSearchRef.current = completedSearch;
      setDebouncedCompletedSearch(completedSearch.trim());
      setCompletedPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [completedSearch, debouncedCompletedSearch]);

  const loadCompletedOrders = useCallback(async (isInitial = false) => {
    if (!storeId) return;
    if (isInitial) setCompletedLoading(true);
    try {
      const res = await platformApi.getStoreOrders(storeId, {
        tab: "completed",
        search: debouncedCompletedSearch || undefined,
        page: completedPage,
        limit: completedLimit,
      });
      const list: StoreOrder[] = res.orders || [];
      setCompletedOrders(list);
      setCompletedTotal(res.total ?? list.length);
      setSelectedOrder((prev) => (prev ? list.find((o) => o.id === prev.id) || prev : null));
    } catch {
      /* ignore */
    } finally {
      if (isInitial) setCompletedLoading(false);
    }
  }, [storeId, debouncedCompletedSearch, completedPage, completedLimit]);

  useEffect(() => {
    loadCompletedOrders(true);
  }, [loadCompletedOrders]);

  // Initial load and steady background polling (silent, no skeleton flicker)
  useEffect(() => {
    if (!storeId) return;
    knownIds.current = null;
    loadActive(true);
    loadIssues();
    const t = setInterval(() => {
      loadActive(false);
      loadIssues();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [storeId, loadActive, loadIssues]);

  // When global inbox detects a change, silently refresh
  const prevWaitingCountRef = useRef(waitingCount);
  useEffect(() => {
    if (prevWaitingCountRef.current !== waitingCount) {
      prevWaitingCountRef.current = waitingCount;
      loadActive(false);
    }
  }, [waitingCount, loadActive]);

  // keep "7 min ago" labels ticking
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  // ---- actions
  const afterChange = async () => {
    await Promise.all([loadActive(false), refreshInbox(), loadCompletedOrders(false)]);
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
      toast.error(err.message || "Couldn't update issue status");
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
      toast.success("Customer issue marked as resolved");
    } catch (err: any) {
      toast.error(err.message || "Couldn't save resolution");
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
      const ready = isOrderReady(o.status);
      if (stageFilter === "new" && ready) return false;
      if (stageFilter === "ready" && !ready) return false;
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

  useEffect(() => {
    setLivePage(1);
  }, [q, stageFilter]);

  const paginatedQueue = useMemo(() => {
    const start = (livePage - 1) * liveLimit;
    return queue.slice(start, start + liveLimit);
  }, [queue, livePage, liveLimit]);

  const counts = useMemo(() => {
    const c = { new: 0, ready: 0 };
    orders.forEach((o) => {
      if (isOrderReady(o.status)) c.ready++;
      else c.new++;
    });
    return c;
  }, [orders]);

  const secondsAgo = updatedAt ? Math.round((Date.now() - updatedAt) / 1000) : null;

  return (
    <div className="space-y-6">
      {/* Header: live status + stage filters + search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Left: Live title & pulse status */}
        <div className="flex items-center gap-3">
          <span className="relative flex h-3 w-3 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 animate-ping" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-600" />
          </span>
          <div>
            <h1 className="text-2xl font-display font-extrabold text-slate-900 tracking-tight leading-none">
              Live Orders
            </h1>
            <p className="text-xs text-slate-600 mt-1 flex items-center gap-1.5 font-medium">
              <span>
                {secondsAgo === null ? "Connecting…" : secondsAgo < 5 ? "Synced just now" : `Synced ${secondsAgo}s ago`}
              </span>
              <span className="text-slate-300">·</span>
              <span>Incoming customer orders ring & appear automatically</span>
            </p>
          </div>
        </div>

        {/* Right: Stage filters + Search input */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5">
          {/* Stage Filter Segmented Group */}
          <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/90 gap-1 text-xs font-semibold shadow-2xs">
            <button
              type="button"
              onClick={() => setStageFilter(null)}
              className={`px-3 py-1.5 rounded-lg transition-all ${
                stageFilter === null
                  ? "bg-white text-slate-900 shadow-xs font-bold"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              All ({orders.length})
            </button>
            <button
              type="button"
              onClick={() => setStageFilter((f) => (f === "new" ? null : "new"))}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-all ${
                stageFilter === "new"
                  ? "bg-amber-600 text-white shadow-xs font-bold"
                  : counts.new > 0
                  ? "text-amber-800 bg-amber-50 hover:bg-amber-100"
                  : "text-slate-500 hover:text-slate-700"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  stageFilter === "new" ? "bg-white" : counts.new > 0 ? "bg-amber-500" : "bg-slate-300"
                }`}
              />
              <span>{counts.new} new</span>
            </button>
            <button
              type="button"
              onClick={() => setStageFilter((f) => (f === "ready" ? null : "ready"))}
              className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-all ${
                stageFilter === "ready"
                  ? "bg-emerald-600 text-white shadow-xs font-bold"
                  : counts.ready > 0
                  ? "text-emerald-800 bg-emerald-50 hover:bg-emerald-100"
                  : "text-slate-500 hover:text-slate-700"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  stageFilter === "ready" ? "bg-white" : counts.ready > 0 ? "bg-emerald-500" : "bg-slate-300"
                }`}
              />
              <span>{counts.ready} ready</span>
            </button>
          </div>

          {/* Search Box */}
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400 pointer-events-none" />
            <Input
              ref={searchInputRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search phone, name, #code..."
              className="pl-9 pr-8 h-9 text-xs sm:text-sm bg-white border-slate-200 rounded-xl focus-visible:ring-1 focus-visible:ring-slate-400"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-2 text-xs text-slate-400 hover:text-slate-600 w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate-100"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd className="absolute right-2.5 top-2.5 text-[10px] text-slate-400 border border-slate-200 rounded px-1.5 py-0.5 pointer-events-none font-mono">
                /
              </kbd>
            )}
          </div>
        </div>
      </div>

      {/* Customer problems (only when there are active issues) */}
      {issues.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-2.5 shadow-2xs">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <span>
              {issues.length} customer problem{issues.length > 1 ? "s" : ""} requiring attention
            </span>
          </div>
          {issues.map((iss) => (
            <div
              key={iss.id}
              className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 bg-white rounded-xl border border-amber-100/90 px-3.5 py-2.5 shadow-2xs"
            >
              <div className="flex-1 min-w-0 text-sm">
                <span className="font-mono font-bold text-slate-900 mr-2 tabular-nums">
                  #{iss.short_code || iss.order_id.slice(-4).toUpperCase()}
                </span>
                <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 mr-2">
                  {ISSUE_KIND[iss.kind] || "Problem"}
                </span>
                {iss.status === "in_progress" && (
                  <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 mr-2">
                    In Progress
                  </span>
                )}
                <span className="font-semibold text-slate-800">{iss.customer_name || "Customer"}</span>
                <span className="text-slate-600"> · {iss.message}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {iss.customer_phone && (
                  <>
                    <a
                      href={`tel:${iss.customer_phone}`}
                      className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 shadow-2xs transition-colors"
                    >
                      <Phone className="w-3.5 h-3.5 text-slate-500" /> Call
                    </a>
                    <a
                      href={`https://wa.me/${waNumber(iss.customer_phone)}?text=${encodeURIComponent(
                        `Namaste ${iss.customer_name || ""}, this is ${storeName} regarding your order #${iss.short_code || ""}.`
                      )}`}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 shadow-2xs transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5 text-emerald-600" /> WhatsApp
                    </a>
                  </>
                )}
                {iss.status === "open" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs font-semibold"
                    onClick={() => startIssue(iss)}
                  >
                    Start
                  </Button>
                )}
                <Button
                  size="sm"
                  className="h-8 text-xs bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg shadow-2xs"
                  onClick={() => setResolving(iss)}
                >
                  Resolve
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* The Live Queue Table */}
      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between">
            <div className="h-5 bg-slate-100 rounded-md w-48 animate-pulse" />
            <div className="h-5 bg-slate-100 rounded-md w-24 animate-pulse" />
          </div>
          <div className="divide-y divide-slate-100">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="p-4 flex items-center justify-between gap-4 animate-pulse">
                <div className="h-4 bg-slate-100 rounded w-16" />
                <div className="h-4 bg-slate-100 rounded w-20" />
                <div className="h-4 bg-slate-100 rounded w-36" />
                <div className="h-4 bg-slate-100 rounded w-16" />
                <div className="h-4 bg-slate-100 rounded w-20" />
                <div className="h-7 bg-slate-100 rounded w-24" />
              </div>
            ))}
          </div>
        </div>
      ) : queue.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-white py-16 px-4 text-center">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 mx-auto flex items-center justify-center mb-3">
            <Inbox className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-800 font-display">
            {q ? "No matching live orders" : "No live orders waiting"}
          </h3>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
            {q
              ? "No orders match your filter. Try clearing the search or checking previous orders below."
              : "When customers place orders via the web shop, they will alert here for packing and counter pickup."}
          </p>
          {q && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearch("");
                setStageFilter(null);
              }}
              className="mt-4 text-xs font-semibold"
            >
              Clear filters
            </Button>
          )}
        </div>
      ) : (
        /* Table View */
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto relative scrollbar-thin">
            <table className="w-full text-sm text-left border-collapse min-w-[840px]">
              <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200 shadow-2xs">
                <tr>
                  <th className="py-3.5 px-4 font-semibold">Order</th>
                  <th className="py-3.5 px-3 font-semibold">Type</th>
                  <th className="py-3.5 px-4 font-semibold">Customer</th>
                  <th className="py-3.5 px-3 font-semibold text-center">Items</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Bill Total</th>
                  <th className="py-3.5 px-4 font-semibold text-center">Status & Action</th>
                  <th className="py-3.5 px-3 font-semibold text-center">Placed</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paginatedQueue.map((o) => {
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
                        isNew ? "bg-amber-50/50" : ""
                      }`}
                    >
                      {/* Order */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          {isNew && (
                            <span className="relative flex h-2 w-2">
                              <span className="absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75 animate-ping" />
                              <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500" />
                            </span>
                          )}
                          <span className="font-mono text-sm font-bold text-slate-900 group-hover:text-indigo-600 transition-colors tabular-nums">
                            #{o.short_code}
                          </span>
                        </div>
                      </td>

                      {/* Type */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-md inline-flex items-center gap-1 border ${
                            (o.fulfillment_type || (o as any).fulfillment) === "delivery"
                              ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                              : "bg-slate-100 text-slate-700 border-slate-200"
                          }`}
                        >
                          {(o.fulfillment_type || (o as any).fulfillment) === "delivery" ? (
                            <>
                              <Truck className="w-3 h-3 text-indigo-600" />
                              <span>Delivery</span>
                            </>
                          ) : (
                            <>
                              <ShoppingBag className="w-3 h-3 text-slate-600" />
                              <span>Pickup</span>
                            </>
                          )}
                        </span>
                      </td>

                      {/* Customer */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center justify-between gap-2 max-w-[230px]">
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 truncate">
                              {o.customer_name || "Customer"}
                            </div>
                            <div className="font-mono text-xs text-slate-500 mt-0.5 tabular-nums">
                              {formatPhoneDisplay(o.customer_phone)}
                            </div>
                          </div>
                          {phoneRaw && (
                            <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                              <a
                                href={`tel:${phoneRaw}`}
                                title="Call customer"
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 border border-slate-200 transition-colors shadow-2xs"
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
                                className="w-7 h-7 rounded-lg flex items-center justify-center text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors shadow-2xs"
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Items */}
                      <td className="py-3.5 px-3 text-center whitespace-nowrap">
                        <span className="font-mono font-semibold text-slate-700 text-xs bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200 tabular-nums">
                          {itemCount} {itemCount === 1 ? "item" : "items"}
                        </span>
                      </td>

                      {/* Bill Total */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="font-display font-bold text-slate-900 tabular-nums text-sm">
                          {rupees(o.total_paise)}
                        </div>
                      </td>

                      {/* Action Button: Ready / Finish */}
                      <td className="py-3 px-4 text-center whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {isPending ? (
                          <Button
                            size="sm"
                            onClick={() => handleMarkOrderReady(o)}
                            className="h-8 px-3.5 bg-[#4a6fa5] hover:bg-[#3d5e8f] text-white font-semibold text-xs gap-1.5 rounded-lg shadow-sm transition-all active:scale-97"
                          >
                            <ShoppingBag className="w-3.5 h-3.5" />
                            <span>Mark Ready</span>
                          </Button>
                        ) : isReady ? (
                          <Button
                            size="sm"
                            onClick={() => handleMarkOrderFinished(o)}
                            className="h-8 px-3.5 bg-[#3d7a5e] hover:bg-[#316655] text-white font-semibold text-xs gap-1.5 rounded-lg shadow-sm transition-all active:scale-97"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Mark Finished</span>
                          </Button>
                        ) : (
                          <span className="text-[11px] font-medium text-slate-500 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded-md">
                            Completed
                          </span>
                        )}
                      </td>

                      {/* Placed time */}
                      <td className="py-3.5 px-3 text-center whitespace-nowrap text-xs text-slate-500 font-medium tabular-nums">
                        {timeAgo(o.created_at)}
                      </td>

                      {/* Details button */}
                      <td className="py-3.5 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setSelectedOrder(o)}
                          className="h-8 px-2.5 text-xs font-semibold text-slate-700 border-slate-200 hover:bg-slate-100 hover:text-slate-900 gap-1 rounded-lg shadow-2xs"
                        >
                          <Eye className="w-3.5 h-3.5 text-slate-500" />
                          <span>View</span>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer for Live Orders */}
          {queue.length > 0 && (
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
              <div>
                Showing{" "}
                <span className="font-semibold text-slate-900 tabular-nums">
                  {Math.min((livePage - 1) * liveLimit + 1, queue.length)}
                </span>
                {" – "}
                <span className="font-semibold text-slate-900 tabular-nums">
                  {Math.min(livePage * liveLimit, queue.length)}
                </span>{" "}
                of <span className="font-semibold text-slate-900 tabular-nums">{queue.length}</span> live orders
              </div>

              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={livePage <= 1}
                  onClick={() => setLivePage((p) => Math.max(1, p - 1))}
                  className="h-8 px-3 text-xs font-semibold bg-white rounded-lg border-slate-300 shadow-2xs"
                >
                  Previous
                </Button>
                <span className="font-medium px-1 tabular-nums">
                  Page {livePage} of {Math.max(1, Math.ceil(queue.length / liveLimit))}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={livePage >= Math.ceil(queue.length / liveLimit)}
                  onClick={() => setLivePage((p) => p + 1)}
                  className="h-8 px-3 text-xs font-semibold bg-white rounded-lg border-slate-300 shadow-2xs"
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Previous / Completed Orders Table */}
      <div className="space-y-3 pt-6 border-t border-slate-200">
        {/* Section Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-display font-extrabold text-slate-900 tracking-tight">
              Previous Orders
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Historical ledger of finished and past orders ({completedTotal.toLocaleString("en-IN")} total)
            </p>
          </div>

          {/* Search bar for past orders */}
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400 pointer-events-none" />
            <Input
              value={completedSearch}
              onChange={(e) => setCompletedSearch(e.target.value)}
              placeholder="Search past orders..."
              className="pl-9 pr-7 h-9 text-xs sm:text-sm bg-white border-slate-200 rounded-xl focus-visible:ring-1 focus-visible:ring-slate-400"
            />
            {completedSearch && (
              <button
                type="button"
                onClick={() => setCompletedSearch("")}
                className="absolute right-2.5 top-2 text-xs text-slate-400 hover:text-slate-600 w-5 h-5 flex items-center justify-center rounded-full hover:bg-slate-100"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Table Container */}
        <div className="bg-white border border-slate-200 rounded-2xl shadow-xs overflow-hidden">
          <div className="overflow-x-auto max-h-[460px] overflow-y-auto relative scrollbar-thin">
            <table className="w-full text-sm text-left border-collapse min-w-[840px]">
              <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200 shadow-2xs">
                <tr>
                  <th className="py-3.5 px-4 font-semibold">Order</th>
                  <th className="py-3.5 px-3 font-semibold">Type</th>
                  <th className="py-3.5 px-4 font-semibold">Customer</th>
                  <th className="py-3.5 px-3 font-semibold text-center">Items</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Bill Total</th>
                  <th className="py-3.5 px-3 font-semibold text-center">Payment</th>
                  <th className="py-3.5 px-3 font-semibold text-center">Date & Time</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {completedLoading ? (
                  <tr>
                    <td colSpan={8} className="py-14 text-center text-sm text-slate-500">
                      <div className="flex items-center justify-center gap-2">
                        <div className="w-4 h-4 rounded-full border-2 border-slate-300 border-t-slate-700 animate-spin" />
                        <span>Loading order records…</span>
                      </div>
                    </td>
                  </tr>
                ) : completedOrders.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-14 text-center text-sm text-slate-500">
                      {completedSearch ? "No previous orders match your search." : "No previous orders recorded yet."}
                    </td>
                  </tr>
                ) : (
                  completedOrders.map((o) => {
                    const phoneRaw = o.customer_phone?.replace(/\D/g, "");
                    const phoneClean =
                      phoneRaw && phoneRaw.length === 10
                        ? `91${phoneRaw}`
                        : phoneRaw && phoneRaw.length === 12 && phoneRaw.startsWith("91")
                        ? phoneRaw
                        : "";
                    const itemCount = o.items?.length || 0;

                    return (
                      <tr
                        key={o.id}
                        onClick={() => setSelectedOrder(o)}
                        className="hover:bg-slate-50/80 cursor-pointer transition-colors group"
                      >
                        {/* Order # */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span className="font-mono text-sm font-bold text-slate-900 group-hover:text-indigo-600 transition-colors tabular-nums">
                            #{o.short_code}
                          </span>
                        </td>

                        {/* Type */}
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-md inline-flex items-center gap-1 border ${
                              (o.fulfillment_type || (o as any).fulfillment) === "delivery"
                                ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                                : "bg-slate-100 text-slate-700 border-slate-200"
                            }`}
                          >
                            {(o.fulfillment_type || (o as any).fulfillment) === "delivery" ? (
                              <>
                                <Truck className="w-3 h-3 text-indigo-600" />
                                <span>Delivery</span>
                              </>
                            ) : (
                              <>
                                <ShoppingBag className="w-3 h-3 text-slate-600" />
                                <span>Pickup</span>
                              </>
                            )}
                          </span>
                        </td>

                        {/* Customer */}
                        <td className="py-3.5 px-4">
                          <div className="flex items-center justify-between gap-2 max-w-[230px]">
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">
                                {o.customer_name || "Customer"}
                              </div>
                              <div className="font-mono text-xs text-slate-500 mt-0.5 tabular-nums">
                                {formatPhoneDisplay(o.customer_phone)}
                              </div>
                            </div>
                            {phoneRaw && (
                              <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                                <a
                                  href={`tel:${phoneRaw}`}
                                  title="Call customer"
                                  className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 border border-slate-200 transition-colors shadow-2xs"
                                >
                                  <Phone className="w-3.5 h-3.5" />
                                </a>
                                <a
                                  href={`https://wa.me/${phoneClean}?text=${encodeURIComponent(
                                    `Namaste ${o.customer_name || ""}, regarding your order #${o.short_code} from ${storeName}.`
                                  )}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  title="WhatsApp customer"
                                  className="w-7 h-7 rounded-lg flex items-center justify-center text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors shadow-2xs"
                                >
                                  <MessageCircle className="w-3.5 h-3.5" />
                                </a>
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Items */}
                        <td className="py-3.5 px-3 text-center whitespace-nowrap">
                          <span className="font-mono font-semibold text-slate-700 text-xs bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200 tabular-nums">
                            {itemCount} {itemCount === 1 ? "item" : "items"}
                          </span>
                        </td>

                        {/* Bill Total */}
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="font-display font-bold text-slate-900 tabular-nums text-sm">
                            {rupees(o.total_paise)}
                          </div>
                        </td>

                        {/* Payment Mode */}
                        <td className="py-3.5 px-3 text-center whitespace-nowrap">
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md uppercase bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">
                            {o.collected_mode || o.payment_status || "Paid"}
                          </span>
                        </td>

                        {/* Date & Time */}
                        <td className="py-3.5 px-3 text-center whitespace-nowrap text-xs text-slate-500 font-medium tabular-nums">
                          {new Date(o.created_at).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                          })}
                          {", "}
                          {new Date(o.created_at).toLocaleTimeString("en-IN", {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </td>

                        {/* View Details */}
                        <td className="py-3.5 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setSelectedOrder(o)}
                            className="h-8 px-2.5 text-xs font-semibold text-slate-700 border-slate-200 hover:bg-slate-100 hover:text-slate-900 gap-1 rounded-lg shadow-2xs"
                          >
                            <Eye className="w-3.5 h-3.5 text-slate-500" />
                            <span>View</span>
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer for Previous Orders */}
          {completedTotal > 0 && (
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
              <div>
                Showing{" "}
                <span className="font-semibold text-slate-900 tabular-nums">
                  {Math.min((completedPage - 1) * completedLimit + 1, completedTotal)}
                </span>
                {" – "}
                <span className="font-semibold text-slate-900 tabular-nums">
                  {Math.min(completedPage * completedLimit, completedTotal)}
                </span>{" "}
                of <span className="font-semibold text-slate-900 tabular-nums">{completedTotal}</span> orders
              </div>

              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={completedPage <= 1 || completedLoading}
                  onClick={() => setCompletedPage((p) => Math.max(1, p - 1))}
                  className="h-8 px-3 text-xs font-semibold bg-white rounded-lg border-slate-300 shadow-2xs"
                >
                  Previous
                </Button>
                <span className="font-medium px-1 tabular-nums">
                  Page {completedPage} of {Math.max(1, Math.ceil(completedTotal / completedLimit))}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={completedPage >= Math.ceil(completedTotal / completedLimit) || completedLoading}
                  onClick={() => setCompletedPage((p) => p + 1)}
                  className="h-8 px-3 text-xs font-semibold bg-white rounded-lg border-slate-300 shadow-2xs"
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Quick Finish & Collect Modal */}
      <Dialog open={!!quickFinishOrder} onOpenChange={(open) => !open && setQuickFinishOrder(null)}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">
              Complete Order · #{quickFinishOrder?.short_code}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Confirm that {quickFinishOrder?.customer_name || "customer"} has paid{" "}
              <strong className="text-slate-800 font-mono tabular-nums">
                {quickFinishOrder ? rupees(quickFinishOrder.total_paise) : ""}
              </strong>{" "}
              and received all goods.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-xs">
            {quickFinishOrder?.payment_status !== "paid" && (
              <div className="space-y-2">
                <span className="text-xs font-bold text-slate-700 block">Payment method collected</span>
                <div className="grid grid-cols-3 gap-2">
                  {(["cash", "upi", "card"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setQuickCollectedMode(mode)}
                      className={`h-9 rounded-lg font-bold text-xs uppercase border transition-all ${
                        quickCollectedMode === mode
                          ? "bg-slate-900 text-white border-slate-900 shadow-2xs"
                          : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-600 space-y-1.5">
              <div className="flex justify-between">
                <span>Customer:</span>
                <span className="font-semibold text-slate-900">{quickFinishOrder?.customer_name || "Customer"}</span>
              </div>
              <div className="flex justify-between">
                <span>Bill Total:</span>
                <span className="font-bold font-mono text-slate-900 tabular-nums">
                  {quickFinishOrder ? rupees(quickFinishOrder.total_paise) : ""}
                </span>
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
              className="bg-[#3d7a5e] hover:bg-[#316655] text-white font-semibold text-xs h-9 px-4 rounded-lg shadow-sm transition-all active:scale-98"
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
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-slate-900">
              Sort Out #{resolving?.short_code}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Contact the customer to agree on a resolution, then record what was done.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="flex flex-wrap gap-2">
              {[
                ["replaced", "Replaced Item"],
                ["delivered_missing", "Delivered Missing Item"],
                ["apology", "Explained / Apologised"],
                ["not_valid", "Not a Valid Issue"],
                ["other", "Other Resolution"],
              ].map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setResolution(v)}
                  className={`h-8 px-3 rounded-full text-xs font-semibold border transition-all ${
                    resolution === v
                      ? "bg-slate-900 text-white border-slate-900 shadow-2xs"
                      : "border-slate-200 text-slate-700 bg-white hover:bg-slate-50"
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
              placeholder="Resolution notes (optional)"
              className="text-xs sm:text-sm resize-none rounded-xl"
            />
            <p className="text-[11px] text-slate-500">
              Note: This resolution note does not adjust physical stock automatically.
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setResolving(null)}
              disabled={savingIssue}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={saveResolution}
              disabled={savingIssue}
              className="bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs h-9 px-4 rounded-lg shadow-sm"
            >
              {savingIssue ? "Saving…" : "Mark as Resolved"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
