import React, { useState, useEffect } from "react";
import {
  ClipboardList,
  CheckCircle2,
  Clock,
  Package,
  Truck,
  Check,
  X,
  AlertTriangle,
  QrCode,
  ArrowRight,
  RefreshCw,
  Phone,
  User,
  ShoppingBag,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import StoreAdminLayout from "./StoreAdminLayout";
import { platformApi } from "@/lib/api/platform";

export default function StoreOrdersBoard() {
  const [storeId, setStoreId] = useState("");
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Handover Verification Modal State
  const [handoverModal, setHandoverModal] = useState<{
    open: boolean;
    orderId: string;
    pickupCode: string;
  }>({
    open: false,
    orderId: "",
    pickupCode: "",
  });

  // Cancel Modal State
  const [cancelModal, setCancelModal] = useState<{
    open: boolean;
    orderId: string;
    reason: string;
  }>({
    open: false,
    orderId: "",
    reason: "",
  });

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("cartpilot_active_store");
    if (saved) setStoreId(saved);
  }, []);

  const fetchOrders = () => {
    if (!storeId) return;
    platformApi
      .getStoreOrders(storeId)
      .then((data) => {
        setOrders(data.orders || []);
      })
      .catch((err) => {
        console.error("Failed to load store orders:", err);
      })
      .finally(() => setLoading(false));
  };

  // Initial fetch and 10s polling interval (§9.6)
  useEffect(() => {
    fetchOrders();
    const interval = setInterval(fetchOrders, 10000);
    return () => clearInterval(interval);
  }, [storeId]);

  const handleTransition = async (orderId: string, toStatus: string, pickupCode?: string, note?: string) => {
    setSubmitting(true);
    try {
      await platformApi.transitionStoreOrder(storeId, orderId, {
        to_status: toStatus,
        pickup_code: pickupCode,
        note,
      });
      toast.success(`Order moved to ${toStatus.replace(/_/g, " ")}`);
      fetchOrders();
    } catch (err: any) {
      toast.error(err.message || "Failed to update order status");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmHandover = async () => {
    if (!handoverModal.pickupCode.trim()) {
      toast.error("Please enter the customer's 6-digit pickup code");
      return;
    }
    await handleTransition(handoverModal.orderId, "COMPLETED", handoverModal.pickupCode.trim());
    setHandoverModal({ open: false, orderId: "", pickupCode: "" });
  };

  const handleConfirmCancel = async () => {
    if (!cancelModal.reason.trim()) {
      toast.error("Please provide a reason for cancellation");
      return;
    }
    await handleTransition(cancelModal.orderId, "CANCELLED", undefined, cancelModal.reason.trim());
    setCancelModal({ open: false, orderId: "", reason: "" });
  };

  const columns = [
    { title: "Needs Packing", status: "CONFIRMED", badgeColor: "bg-indigo-600" },
    { title: "In Progress", status: "PICKING", badgeColor: "bg-amber-600" },
    { title: "Ready for Pickup", status: "READY_FOR_PICKUP", badgeColor: "bg-emerald-600" },
    { title: "Completed", status: "COMPLETED", badgeColor: "bg-slate-700" },
  ];

  return (
    <StoreAdminLayout>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <ClipboardList className="h-5 w-5 text-emerald-600" />
              Order Fulfillment Board
            </h1>
            <p className="text-xs text-slate-500">
              Live incoming customer orders for in-store pickup and delivery. Auto-polls every 10s.
            </p>
          </div>

          <Button variant="outline" size="sm" onClick={fetchOrders} className="gap-1.5 text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>

        {/* Board Columns */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 overflow-x-auto pb-4">
          {columns.map((col) => {
            const colOrders = orders.filter((o) => o.status === col.status);

            return (
              <div key={col.status} className="flex flex-col min-w-[260px] bg-slate-100/70 dark:bg-slate-900/40 rounded-2xl p-3 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-xs text-slate-800 dark:text-slate-200">{col.title}</span>
                    <Badge className={`${col.badgeColor} text-white text-[10px] h-5 w-5 rounded-full p-0 flex items-center justify-center`}>
                      {colOrders.length}
                    </Badge>
                  </div>
                </div>

                <div className="space-y-3 flex-1 overflow-y-auto max-h-[calc(100vh-250px)]">
                  {colOrders.length === 0 ? (
                    <div className="text-center py-12 text-slate-400 text-xs">No orders</div>
                  ) : (
                    colOrders.map((ord) => (
                      <Card key={ord.id} className="rounded-xl border-slate-200 dark:border-slate-800 shadow-sm p-3.5 space-y-2.5 bg-white dark:bg-slate-900">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[10px] text-slate-400">#{ord.id.slice(-6)}</span>
                          <Badge variant="outline" className="text-[10px] uppercase font-semibold text-emerald-700 bg-emerald-50">
                            {ord.fulfillment}
                          </Badge>
                        </div>

                        <div>
                          <div className="font-bold text-xs text-slate-900 dark:text-slate-100 flex items-center gap-1">
                            <User className="h-3 w-3 text-slate-400" />
                            {ord.customer_name || "Shopper"}
                          </div>
                          {ord.customer_phone && (
                            <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                              <Phone className="h-3 w-3 text-slate-400" />
                              {ord.customer_phone}
                            </div>
                          )}
                        </div>

                        {/* Order Items Snapshot */}
                        <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 space-y-1 text-[11px]">
                          {ord.items?.slice(0, 3).map((it: any, i: number) => (
                            <div key={i} className="flex justify-between line-clamp-1">
                              <span className="text-slate-700 dark:text-slate-300">
                                {it.qty} × {it.name}
                              </span>
                            </div>
                          ))}
                          {(ord.items?.length || 0) > 3 && (
                            <div className="text-[10px] text-slate-400 italic">
                              +{(ord.items?.length || 0) - 3} more items
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100 dark:border-slate-800">
                          <span className="font-extrabold text-slate-900 dark:text-white">
                            ₹{(ord.total_paise / 100).toFixed(2)}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {new Date(ord.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                          </span>
                        </div>

                        {/* Action Buttons per Status */}
                        <div className="pt-2 flex items-center gap-1.5">
                          {col.status === "CONFIRMED" && (
                            <Button
                              size="sm"
                              disabled={submitting}
                              onClick={() => handleTransition(ord.id, "PICKING")}
                              className="w-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs h-7 rounded-lg"
                            >
                              Start Picking
                            </Button>
                          )}

                          {col.status === "PICKING" && (
                            <Button
                              size="sm"
                              disabled={submitting}
                              onClick={() => handleTransition(ord.id, "READY_FOR_PICKUP")}
                              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-7 rounded-lg"
                            >
                              Mark Ready
                            </Button>
                          )}

                          {col.status === "READY_FOR_PICKUP" && (
                            <Button
                              size="sm"
                              disabled={submitting}
                              onClick={() => setHandoverModal({ open: true, orderId: ord.id, pickupCode: "" })}
                              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-7 rounded-lg gap-1"
                            >
                              <QrCode className="h-3.5 w-3.5" />
                              Handover
                            </Button>
                          )}

                          {col.status !== "COMPLETED" && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={submitting}
                              onClick={() => setCancelModal({ open: true, orderId: ord.id, reason: "" })}
                              className="text-red-500 hover:bg-red-50 h-7 px-2"
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </Card>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Handover Code Verification Modal */}
      <Dialog open={handoverModal.open} onOpenChange={(open) => !open && setHandoverModal({ open: false, orderId: "", pickupCode: "" })}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-600">
              <QrCode className="h-5 w-5" />
              Verify Customer Pickup Code
            </DialogTitle>
            <DialogDescription>
              Ask the customer for their 6-digit verification code to complete order handover and deduct stock.
            </DialogDescription>
          </DialogHeader>

          <div className="py-3 space-y-2">
            <Input
              type="text"
              maxLength={6}
              placeholder="e.g. 582914"
              value={handoverModal.pickupCode}
              onChange={(e) => setHandoverModal({ ...handoverModal, pickupCode: e.target.value })}
              className="text-center font-mono font-bold text-2xl tracking-widest h-12"
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setHandoverModal({ open: false, orderId: "", pickupCode: "" })}>
              Cancel
            </Button>
            <Button onClick={handleConfirmHandover} className="bg-emerald-600 text-white">
              Verify & Complete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel Order Modal */}
      <Dialog open={cancelModal.open} onOpenChange={(open) => !open && setCancelModal({ open: false, orderId: "", reason: "" })}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-600 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              Cancel Order
            </DialogTitle>
            <DialogDescription>
              Cancelling releases held reservations. If customer already paid, an automatic refund will be issued.
            </DialogDescription>
          </DialogHeader>

          <div className="py-2">
            <Input
              placeholder="Reason (e.g. Customer requested, damaged item...)"
              value={cancelModal.reason}
              onChange={(e) => setCancelModal({ ...cancelModal, reason: e.target.value })}
              className="text-xs"
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setCancelModal({ open: false, orderId: "", reason: "" })}>
              Back
            </Button>
            <Button variant="destructive" onClick={handleConfirmCancel}>
              Confirm Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </StoreAdminLayout>
  );
}
