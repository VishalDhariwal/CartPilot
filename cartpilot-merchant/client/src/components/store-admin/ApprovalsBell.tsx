import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useLocation, Link } from "wouter";
import {
  Check,
  X,
  Bell,
  ShoppingBag,
  Star,
  RotateCcw,
  ShieldAlert,
  CheckCheck,
  ArrowRight,
} from "lucide-react";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { platformApi } from "@/lib/api/platform";
import { rupees } from "@/lib/pricing";
import { toast } from "sonner";
import { hasRole } from "@/contexts/AuthContext";
import { useOrderInbox } from "@/hooks/useOrderInbox";
import { formatOrderDisplayId } from "@/lib/order";
import type { StoreRole } from "@/lib/session";

export interface ApprovalItem {
  id: string;
  kind:
    | "discount_over_limit"
    | "cancel_bill"
    | "return"
    | "price_override"
    | "ops_action"
    | "bill_review"
    | "negative_review"
    | "refund"
    | "flagged_bill"
    | string;
  title: string;
  subtitle: string;
  amount_paise?: number | null;
  requested_by?: string;
  created_at?: string;
  expires_at?: string;
  meta?: any;
}

interface NotificationItem {
  id: string;
  rawId: string;
  type: "order" | "review" | "refund" | "approval" | "flagged_bill" | "ops";
  title: string;
  subtitle: string;
  timestamp?: string;
  amountPaise?: number | null;
  href?: string;
  rawItem?: any;
  isApprovalAction?: boolean;
}

const FINISHED_ORDER_STATUSES = new Set([
  "CANCELLED",
  "REJECTED",
  "DELIVERED",
  "COMPLETED",
  "PICKED_UP",
  "EXPIRED",
  "FAILED_STOCK",
  "VOIDED",
]);

function isFinishedOrderStatus(status?: string | null): boolean {
  return Boolean(status && FINISHED_ORDER_STATUSES.has(status.toUpperCase()));
}

function getStorageKey(storeId: string | null): string {
  return `cartpilot_dismissed_notifications_${storeId || "default"}`;
}

function loadDismissedIds(storeId: string | null): Set<string> {
  try {
    const raw = localStorage.getItem(getStorageKey(storeId));
    if (raw) return new Set(JSON.parse(raw));
  } catch {
    // ignore
  }
  return new Set();
}

function saveDismissedIds(storeId: string | null, ids: Set<string>): void {
  try {
    const arr = Array.from(ids).slice(-500);
    localStorage.setItem(getStorageKey(storeId), JSON.stringify(arr));
  } catch {
    // ignore
  }
}

function formatTimeAgo(isoString?: string): string {
  if (!isoString) return "";
  try {
    const diffSec = Math.floor((Date.now() - new Date(isoString).getTime()) / 1000);
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    return `${diffDay}d ago`;
  } catch {
    return "";
  }
}

export function ApprovalsBell({
  storeId,
  role,
}: {
  storeId: string | null;
  role?: StoreRole;
}) {
  const [, setLocation] = useLocation();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Set of dismissed/read notification IDs
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() =>
    loadDismissedIds(storeId)
  );

  const canDecide = hasRole(role, "manager");
  const { summary, refresh: refreshInbox } = useOrderInbox();

  // Hover delay handling
  const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const handleMouseEnter = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    setOpen(true);
  };

  const handleMouseLeave = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
    }
    hoverTimeoutRef.current = setTimeout(() => {
      setOpen(false);
    }, 250);
  };

  // Reload dismissed set when storeId changes
  useEffect(() => {
    setDismissedIds(loadDismissedIds(storeId));
  }, [storeId]);

  const loadApprovals = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getApprovals(storeId);
      setItems(res.items || res.approvals || []);
    } catch {
      // ignore
    }
  }, [storeId]);

  useEffect(() => {
    if (!storeId) return;
    loadApprovals();
    const timer = setInterval(loadApprovals, 15000);
    return () => clearInterval(timer);
  }, [storeId, loadApprovals]);

  // Construct active unified notification list (excluding finished/handed-over orders)
  const activeOrders = useMemo(() => {
    return (summary?.latest || []).filter((o) => !isFinishedOrderStatus(o.status));
  }, [summary?.latest]);

  // Auto-mark order-arrived notifications as read when the order is finished / handed over
  const seenActiveOrderMetaRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    seenActiveOrderMetaRef.current.clear();
  }, [storeId]);

  useEffect(() => {
    if (!summary) return;
    const latest = summary.latest || [];
    const activeMap = new Map<string, number>();
    const toDismiss: string[] = [];

    for (const o of latest) {
      if (isFinishedOrderStatus(o.status)) {
        toDismiss.push(`ord_${o.id}`);
      } else {
        const ts = o.created_at ? new Date(o.created_at).getTime() : Date.now();
        activeMap.set(o.id, Number.isFinite(ts) ? ts : Date.now());
      }
    }

    const oldestLatestTs = latest.reduce((min, o) => {
      const ts = o.created_at ? new Date(o.created_at).getTime() : Infinity;
      return ts < min ? ts : min;
    }, Infinity);

    seenActiveOrderMetaRef.current.forEach((createdTs, ordId) => {
      if (!activeMap.has(ordId) && (latest.length < 15 || createdTs >= oldestLatestTs)) {
        toDismiss.push(`ord_${ordId}`);
      }
    });

    seenActiveOrderMetaRef.current = activeMap;

    if (toDismiss.length > 0) {
      toDismiss.forEach((id) => viewedOrderIdsRef.current.delete(id));
      setDismissedIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of toDismiss) {
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        }
        if (!changed) return prev;
        saveDismissedIds(storeId, next);
        return next;
      });
    }
  }, [summary, storeId]);

  // Track order IDs currently visible when the notification center is opened
  const prevOpenRef = useRef(false);
  const viewedOrderIdsRef = useRef<Set<string>>(new Set());

  // Rule: When visiting the notification centre and closing it, viewed order notifications are removed!
  useEffect(() => {
    // If transitioning from OPEN -> CLOSED
    if (prevOpenRef.current && !open) {
      if (viewedOrderIdsRef.current.size > 0) {
        setDismissedIds((prev) => {
          const next = new Set(prev);
          viewedOrderIdsRef.current.forEach((id) => next.add(id));
          saveDismissedIds(storeId, next);
          return next;
        });
        viewedOrderIdsRef.current.clear();
      }
    }

    // If transitioning from CLOSED -> OPEN
    if (!prevOpenRef.current && open) {
      void refreshInbox();
      void loadApprovals();
      // Record all order notification IDs currently displayed
      const orderNotificationIds = activeOrders
        .map((o) => `ord_${o.id}`)
        .filter((id) => !dismissedIds.has(id));
      viewedOrderIdsRef.current = new Set(orderNotificationIds);
    }

    prevOpenRef.current = open;
  }, [open, activeOrders, dismissedIds, storeId, refreshInbox, loadApprovals]);

  // Convert raw items into unified notification items
  const allNotifications: NotificationItem[] = useMemo(() => {
    const list: NotificationItem[] = [];

    // 1. Live Customer Orders
    for (const ord of activeOrders) {
      const id = `ord_${ord.id}`;
      if (dismissedIds.has(id)) continue;

      const displayCode = formatOrderDisplayId(ord) || ord.short_code || ord.id.slice(0, 8);
      const cust = ord.customer_name || "Customer";
      const total = ord.total_paise != null ? rupees(ord.total_paise) : "";
      const count = ord.item_count || 1;

      list.push({
        id,
        rawId: ord.id,
        type: "order",
        title: `Order ${displayCode} received`,
        subtitle: `${cust} · ${total} · ${count} ${count > 1 ? "items" : "item"}`,
        timestamp: ord.created_at,
        amountPaise: ord.total_paise,
        href: `/store-admin/orders?tab=new&order_id=${ord.id}`,
        rawItem: ord,
      });
    }

    // 2. Approvals, Negative Reviews, Refunds, and Alerts
    for (const it of items) {
      const notifId = it.id.startsWith("rev_") || it.id.startsWith("apr_") ? it.id : `apr_${it.id}`;
      if (dismissedIds.has(notifId)) continue;

      if (it.kind === "negative_review") {
        const orderId = it.meta?.order_id || "";
        list.push({
          id: notifId,
          rawId: it.id,
          type: "review",
          title: it.title || "Low rating alert",
          subtitle: it.subtitle || "Customer submitted feedback",
          timestamp: it.created_at,
          href: orderId ? `/store-admin/orders?order_id=${orderId}` : `/store-admin/orders`,
          rawItem: it,
        });
      } else if (it.kind === "refund") {
        list.push({
          id: notifId,
          rawId: it.id,
          type: "refund",
          title: it.title || "Refund Issued",
          subtitle: it.subtitle || "Refund transaction recorded",
          timestamp: it.created_at,
          amountPaise: it.amount_paise,
          href: it.meta?.order_id ? `/store-admin/orders?order_id=${it.meta.order_id}` : `/store-admin/sales`,
          rawItem: it,
        });
      } else if (it.kind === "flagged_bill") {
        list.push({
          id: notifId,
          rawId: it.id,
          type: "flagged_bill",
          title: it.title || "Flagged Bill",
          subtitle: it.subtitle || "Needs cashier or manager check",
          timestamp: it.created_at,
          amountPaise: it.amount_paise,
          href: `/store-admin/sales`,
          rawItem: it,
        });
      } else {
        // Staff counter approval or ops action
        list.push({
          id: notifId,
          rawId: it.id,
          type: "approval",
          title: it.title,
          subtitle: `${it.subtitle}${it.amount_paise ? ` · ${rupees(it.amount_paise)}` : ""}`,
          timestamp: it.created_at,
          amountPaise: it.amount_paise,
          rawItem: it,
          isApprovalAction: canDecide,
        });
      }
    }

    return list;
  }, [activeOrders, items, dismissedIds, canDecide]);

  // Single item dismissal (tick button)
  const handleDismissItem = (id: string) => {
    setDismissedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      saveDismissedIds(storeId, next);
      return next;
    });
    // Remove from viewed orders ref if present
    viewedOrderIdsRef.current.delete(id);
  };

  // Clear all button
  const handleClearAll = () => {
    if (allNotifications.length === 0) return;
    setDismissedIds((prev) => {
      const next = new Set(prev);
      allNotifications.forEach((n) => next.add(n.id));
      saveDismissedIds(storeId, next);
      return next;
    });
    viewedOrderIdsRef.current.clear();
    toast.success("All notifications cleared");
  };

  // Clicking an item: dismiss it and navigate
  const handleItemClick = (notif: NotificationItem) => {
    handleDismissItem(notif.id);
    setOpen(false);
    if (notif.href) {
      setLocation(notif.href);
    }
  };

  // Staff Approval Actions
  const handleApprove = async (item: ApprovalItem) => {
    if (!storeId || submitting) return;
    setSubmitting(true);
    try {
      if (item.kind === "ops_action") {
        await platformApi.approveOpsAction(storeId, item.id);
      } else {
        await platformApi.decideApproval(storeId, item.id, "approved");
      }
      toast.success("Approved successfully");
      handleDismissItem(item.id.startsWith("apr_") ? item.id : `apr_${item.id}`);
      await loadApprovals();
    } catch (err: any) {
      toast.error(err.message || "Failed to approve");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async (item: ApprovalItem) => {
    if (!storeId || submitting) return;
    setSubmitting(true);
    try {
      if (item.kind === "ops_action") {
        await platformApi.rejectOpsAction(storeId, item.id, rejectNote || "Rejected by manager");
      } else {
        await platformApi.decideApproval(storeId, item.id, "rejected", rejectNote || "Declined");
      }
      toast.success("Request rejected");
      setRejectId(null);
      setRejectNote("");
      handleDismissItem(item.id.startsWith("apr_") ? item.id : `apr_${item.id}`);
      await loadApprovals();
    } catch (err: any) {
      toast.error(err.message || "Failed to reject");
    } finally {
      setSubmitting(false);
    }
  };

  const totalCount = allNotifications.length;
  const hasOrdersWaiting = allNotifications.some((n) => n.type === "order");

  return (
    <div
      className="relative inline-block"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              setOpen((prev) => !prev);
            }}
            className={`relative w-9 h-9 rounded-xl grid place-items-center transition-all ${
              open
                ? "bg-slate-100 text-slate-900"
                : totalCount > 0
                ? "text-slate-800 hover:bg-slate-100"
                : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            }`}
            title={
              totalCount > 0
                ? `${totalCount} unread notification${totalCount > 1 ? "s" : ""}`
                : "Notification Center"
            }
            aria-label="Notifications"
          >
            <Bell className="w-[18px] h-[18px]" />
            {totalCount > 0 && (
              <span
                className={`absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold grid place-items-center ring-2 ring-white shadow-2xs ${
                  hasOrdersWaiting ? "animate-pulse" : ""
                }`}
              >
                {totalCount > 99 ? "99+" : totalCount}
              </span>
            )}
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="end"
          sideOffset={8}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          className="w-[calc(100vw-32px)] max-w-[390px] sm:w-[410px] p-0 shadow-2xl rounded-2xl border border-slate-200/90 overflow-hidden bg-white z-50 animate-in fade-in-0 zoom-in-95 duration-150"
        >
          {/* Header */}
          <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-xs text-slate-900 tracking-tight">
                Notifications
              </span>
              {totalCount > 0 && (
                <span className="text-[10px] font-extrabold bg-rose-100 text-rose-700 px-2 py-0.5 rounded-full border border-rose-200">
                  {totalCount} new
                </span>
              )}
            </div>

            {totalCount > 0 && (
              <button
                type="button"
                onClick={handleClearAll}
                className="text-[11px] font-semibold text-slate-500 hover:text-slate-900 transition-colors flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-slate-200/60"
                title="Dismiss all notifications"
              >
                <CheckCheck className="w-3.5 h-3.5 text-slate-400" />
                Clear all
              </button>
            )}
          </div>

          {/* Scrollable Notification List */}
          <div className="max-h-[380px] overflow-y-auto divide-y divide-slate-100 overscroll-contain">
            {allNotifications.length === 0 ? (
              <div className="py-12 px-6 text-center text-slate-400">
                <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center mx-auto mb-2 text-slate-400">
                  <CheckCheck className="w-5 h-5 text-emerald-600" />
                </div>
                <p className="text-xs font-bold text-slate-700">All caught up</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  No new orders, reviews, or approvals right now
                </p>
              </div>
            ) : (
              allNotifications.map((notif) => (
                <div
                  key={notif.id}
                  onClick={() => handleItemClick(notif)}
                  className="group relative flex items-start gap-3 p-3.5 hover:bg-slate-50/90 transition-colors cursor-pointer"
                >
                  {/* Category Icon Badge */}
                  <div className="shrink-0 mt-0.5">
                    {notif.type === "order" ? (
                      <div className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-200/80 text-emerald-700 flex items-center justify-center shadow-2xs">
                        <ShoppingBag className="w-4 h-4" />
                      </div>
                    ) : notif.type === "review" ? (
                      <div className="w-8 h-8 rounded-xl bg-amber-50 border border-amber-200/80 text-amber-600 flex items-center justify-center shadow-2xs">
                        <Star className="w-4 h-4 fill-amber-500" />
                      </div>
                    ) : notif.type === "refund" ? (
                      <div className="w-8 h-8 rounded-xl bg-rose-50 border border-rose-200/80 text-rose-600 flex items-center justify-center shadow-2xs">
                        <RotateCcw className="w-4 h-4" />
                      </div>
                    ) : (
                      <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-200/80 text-indigo-600 flex items-center justify-center shadow-2xs">
                        <ShieldAlert className="w-4 h-4" />
                      </div>
                    )}
                  </div>

                  {/* Notification Content */}
                  <div className="flex-1 min-w-0 pr-1">
                    <div className="flex items-baseline justify-between gap-1">
                      <p className="text-xs font-bold text-slate-900 truncate">
                        {notif.title}
                      </p>
                      {notif.timestamp && (
                        <span className="text-[10px] text-slate-400 shrink-0 font-medium">
                          {formatTimeAgo(notif.timestamp)}
                        </span>
                      )}
                    </div>

                    <p className="text-[11px] text-slate-600 line-clamp-2 mt-0.5 leading-relaxed">
                      {notif.subtitle}
                    </p>

                    {/* Quick Inline Actions for Approvals */}
                    {notif.isApprovalAction && notif.rawItem && (
                      <div
                        className="mt-2.5 pt-2 border-t border-slate-100 flex items-center gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {rejectId === notif.rawItem.id ? (
                          <div className="w-full space-y-1.5">
                            <Input
                              placeholder="Reason for rejecting..."
                              value={rejectNote}
                              onChange={(e) => setRejectNote(e.target.value)}
                              className="h-7 text-xs"
                              autoFocus
                            />
                            <div className="flex gap-1.5">
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => handleReject(notif.rawItem)}
                                disabled={submitting}
                                className="h-6 px-2 text-[11px] font-bold"
                              >
                                Confirm Reject
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setRejectId(null);
                                  setRejectNote("");
                                }}
                                className="h-6 px-2 text-[11px]"
                              >
                                Cancel
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handleApprove(notif.rawItem)}
                              disabled={submitting}
                              className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs transition-colors flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" /> Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectId(notif.rawItem.id)}
                              disabled={submitting}
                              className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-600 transition-colors flex items-center gap-1"
                            >
                              <X className="w-3 h-3" /> Reject
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Small Tick Button on the right (Mark as read / Dismiss) */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDismissItem(notif.id);
                    }}
                    title="Mark as read"
                    aria-label="Mark as read"
                    className="shrink-0 mt-0.5 w-6 h-6 rounded-full flex items-center justify-center text-slate-300 hover:text-emerald-600 hover:bg-emerald-50 transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          {/* Footer Quick Links */}
          <div className="bg-slate-50 border-t border-slate-100 px-3.5 py-2 flex items-center justify-between text-[11px]">
            <Link
              href="/store-admin/orders"
              onClick={() => setOpen(false)}
              className="font-bold text-slate-600 hover:text-slate-900 transition-colors flex items-center gap-1"
            >
              <span>View Live Orders</span>
              <ArrowRight className="w-3 h-3" />
            </Link>

            {canDecide && (
              <Link
                href="/store-admin/sales"
                onClick={() => setOpen(false)}
                className="font-semibold text-slate-500 hover:text-slate-800 transition-colors"
              >
                Sales & History
              </Link>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
