import React, { useState, useEffect, useCallback } from "react";
import { Link } from "wouter";
import { Check, X, AlertTriangle, Bell, Clock, ShoppingBag, ArrowRight } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { platformApi } from "@/lib/api/platform";
import { rupees } from "@/lib/pricing";
import { toast } from "sonner";
import { hasRole } from "@/contexts/AuthContext";
import { useOrderInbox } from "@/hooks/useOrderInbox";
import type { StoreRole } from "@/lib/session";

export interface ApprovalItem {
  id: string;
  kind: "discount_over_limit" | "cancel_bill" | "return" | "price_override" | "ops_action" | "bill_review";
  title: string;
  subtitle: string;
  amount_paise?: number | null;
  requested_by?: string;
  created_at?: string;
  expires_at?: string;
  meta?: any;
}

export function ApprovalsBell({
  storeId,
  role,
}: {
  storeId: string | null;
  role?: StoreRole;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const canDecide = hasRole(role, "manager");

  const loadApprovals = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await platformApi.getApprovals(storeId);
      setItems(res.items || []);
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
      await loadApprovals();
    } catch (err: any) {
      toast.error(err.message || "Failed to reject");
    } finally {
      setSubmitting(false);
    }
  };

  const { waitingCount, summary } = useOrderInbox();
  const totalCount = items.length + waitingCount;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`relative w-8 h-8 rounded-lg grid place-items-center transition-colors ${
          totalCount > 0 ? "text-slate-800 hover:bg-slate-100" : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
        }`}
        title={
          totalCount > 0
            ? `${waitingCount > 0 ? `${waitingCount} new order${waitingCount > 1 ? "s" : ""}, ` : ""}${items.length} request${items.length !== 1 ? "s" : ""}`
            : "Notifications"
        }
        aria-label="Notifications"
      >
        <Bell className="w-[18px] h-[18px]" />
        {totalCount > 0 && (
          <span className={`absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold grid place-items-center ring-2 ring-white ${waitingCount > 0 ? "animate-pulse" : ""}`}>
            {totalCount}
          </span>
        )}
      </button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md p-0 flex flex-col">
          <SheetHeader className="p-4 border-b border-slate-100 bg-slate-50/50">
            <div className="flex items-center justify-between">
              <SheetTitle className="text-base font-bold text-slate-900">
                Notifications
              </SheetTitle>
              {totalCount > 0 && (
                <span className="text-xs font-semibold bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full">
                  {totalCount} waiting
                </span>
              )}
            </div>
            <SheetDescription className="text-xs text-slate-500">
              New online orders, staff approval requests, bill reviews and alerts.
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Online Orders Section */}
            {waitingCount > 0 && (
              <div className="p-3.5 rounded-xl border border-rose-200 bg-rose-50/70 shadow-sm space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
                    <h4 className="text-sm font-extrabold text-slate-900">
                      {waitingCount} Online Order{waitingCount > 1 ? "s" : ""} Waiting
                    </h4>
                  </div>
                  <Link
                    href="/store-admin/orders"
                    onClick={() => setOpen(false)}
                    className="text-xs font-bold text-teal-700 hover:underline flex items-center gap-1"
                  >
                    View all <ArrowRight className="w-3 h-3" />
                  </Link>
                </div>
                <p className="text-xs text-slate-600">
                  New customer orders waiting to be accepted and packed.
                </p>

                {summary?.latest && summary.latest.slice(0, 3).map((ord) => (
                  <div
                    key={ord.id}
                    className="bg-white rounded-lg p-2.5 border border-rose-100 flex items-center justify-between text-xs"
                  >
                    <div>
                      <p className="font-bold text-slate-900">{ord.order_number || ord.id.slice(0, 8)}</p>
                      <p className="text-[11px] text-slate-500">{ord.customer_name} · {ord.item_count} items</p>
                    </div>
                    <div className="text-right">
                      <p className="font-extrabold text-slate-900">{rupees(ord.total_paise)}</p>
                      <span className="text-[10px] font-bold text-rose-600 uppercase tracking-wider">{ord.status}</span>
                    </div>
                  </div>
                ))}

                <Link
                  href="/store-admin/orders"
                  onClick={() => setOpen(false)}
                  className="w-full h-8 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition-all"
                >
                  <ShoppingBag className="w-3.5 h-3.5" /> Open Orders Page
                </Link>
              </div>
            )}

            {/* Approvals & Staff Requests */}
            {items.length === 0 && waitingCount === 0 ? (
              <div className="py-12 text-center text-slate-400">
                <Check className="w-10 h-10 mx-auto text-emerald-500 mb-2 opacity-80" />
                <p className="text-sm font-semibold text-slate-700">All caught up</p>
                <p className="text-xs text-slate-500 mt-1">When new orders or staff requests arrive, they will appear here.</p>
              </div>
            ) : (
              items.map((it) => (
                <div
                  key={it.id}
                  className="p-3.5 rounded-xl border border-slate-200 bg-white shadow-sm space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-100 text-slate-700 mb-1">
                        {it.kind.replace(/_/g, " ")}
                      </span>
                      <h4 className="text-sm font-bold text-slate-900">{it.title}</h4>
                      <p className="text-xs text-slate-600 mt-0.5">{it.subtitle}</p>
                    </div>
                    {it.amount_paise != null && (
                      <span className="text-sm font-extrabold text-slate-900 shrink-0">
                        {rupees(it.amount_paise)}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-slate-100">
                    <span>By: {it.requested_by || "Staff"}</span>
                    {it.expires_at && (
                      <span className="flex items-center gap-1 text-amber-700">
                        <Clock className="w-3 h-3" />
                        Expiring soon
                      </span>
                    )}
                  </div>

                  {canDecide ? (
                    rejectId === it.id ? (
                      <div className="space-y-2 pt-2">
                        <Input
                          placeholder="Reason for rejecting (optional)..."
                          value={rejectNote}
                          onChange={(e) => setRejectNote(e.target.value)}
                          className="h-8 text-xs"
                          autoFocus
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => handleReject(it)}
                            disabled={submitting}
                            className="flex-1 h-8 text-xs font-semibold"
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
                            className="h-8 text-xs"
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex gap-2 pt-1">
                        <Button
                          size="sm"
                          onClick={() => handleApprove(it)}
                          disabled={submitting}
                          className="flex-1 h-8 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center gap-1"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setRejectId(it.id)}
                          disabled={submitting}
                          className="h-8 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </Button>
                      </div>
                    )
                  ) : (
                    <div className="text-[11px] text-slate-400 italic">
                      Waiting for owner or manager decision
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
