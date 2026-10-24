import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, Phone, MessageCircle, ChevronDown, AlertTriangle } from "lucide-react";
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
      setDoneOrders(res.orders || []);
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

  // ---- view
  const q = search.trim().toLowerCase();
  const matches = (o: StoreOrder) =>
    !q ||
    o.short_code?.toLowerCase().includes(q) ||
    (o.customer_name || "").toLowerCase().includes(q) ||
    (o.customer_phone || "").replace(/\D/g, "").endsWith(q.replace(/\D/g, "") || "~");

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
    [orders, q]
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
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <span className={`px-2.5 py-1 rounded-full ${counts.new ? "bg-rose-600 text-white" : "bg-slate-100 text-slate-500"}`}>
              {counts.new} new
            </span>
            <span className={`px-2.5 py-1 rounded-full ${counts.packing ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-500"}`}>
              {counts.packing} packing
            </span>
            <span className={`px-2.5 py-1 rounded-full ${counts.ready ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500"}`}>
              {counts.ready} ready
            </span>
          </div>
          <div className="relative w-40 sm:w-52">
            <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Order, name, phone"
              className="pl-8 h-9 text-sm"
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
                <Button size="sm" className="h-8 text-xs bg-teal-700 hover:bg-teal-800 text-white" onClick={() => setResolving(iss)}>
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
      ) : (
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
              <li key={o.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                <span className="font-mono font-bold text-slate-900 w-16">#{o.short_code}</span>
                <span className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded-full ${STAGE[o.status]?.tag || "bg-slate-100 text-slate-600"}`}>
                  {STAGE[o.status]?.label || o.status}
                </span>
                <span className="flex-1 min-w-0 truncate text-slate-700">{o.customer_name || "Customer"}</span>
                <span className="tabular-nums font-semibold text-slate-900">{rupees(o.total_paise)}</span>
                <span className="text-xs text-slate-400 w-16 text-right">
                  {new Date(o.created_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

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
                    resolution === v ? "bg-teal-700 text-white border-teal-700" : "border-slate-200 text-slate-600 hover:bg-slate-50"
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
            <Button onClick={saveResolution} disabled={savingIssue} className="bg-teal-700 hover:bg-teal-800 text-white">
              {savingIssue ? "Saving…" : "Mark sorted"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
