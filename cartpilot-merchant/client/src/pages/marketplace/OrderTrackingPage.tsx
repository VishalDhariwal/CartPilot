import React, { useState, useEffect } from "react";
import { Link, useRoute } from "wouter";
import {
  CheckCircle2,
  Clock,
  Package,
  Truck,
  Store,
  MapPin,
  Phone,
  Copy,
  AlertCircle,
  XCircle,
  ArrowLeft,
  QrCode,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import MarketplaceLayout from "./MarketplaceLayout";
import { platformApi } from "@/lib/api/platform";

export default function OrderTrackingPage() {
  const [, params] = useRoute("/orders/:id");
  const orderId = params?.id || "";

  const [order, setOrder] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [cancelling, setCancelling] = useState(false);

  const fetchOrder = () => {
    if (!orderId) return;
    platformApi
      .getOrder(orderId)
      .then((data) => {
        setOrder(data);
      })
      .catch((err) => {
        console.error("Failed to load order:", err);
      })
      .finally(() => setLoading(false));
  };

  // Initial fetch and 10s polling interval (§13 Phase 3)
  useEffect(() => {
    fetchOrder();
    const interval = setInterval(fetchOrder, 10000);
    return () => clearInterval(interval);
  }, [orderId]);

  const handleCopyPickupCode = () => {
    if (order?.pickup_code) {
      navigator.clipboard.writeText(order.pickup_code);
      toast.success("Pickup verification code copied to clipboard");
    }
  };

  const handleCancelOrder = async () => {
    if (!confirm("Are you sure you want to cancel this order?")) return;
    setCancelling(true);
    try {
      await platformApi.cancelCustomerOrder(orderId);
      toast.success("Order cancelled");
      fetchOrder();
    } catch (err: any) {
      toast.error(err.message || "Could not cancel order");
    } finally {
      setCancelling(false);
    }
  };

  if (loading && !order) {
    return (
      <MarketplaceLayout>
        <div className="max-w-2xl mx-auto space-y-4 py-8">
          <div className="h-40 rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
          <div className="h-60 rounded-2xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
        </div>
      </MarketplaceLayout>
    );
  }

  if (!order) {
    return (
      <MarketplaceLayout>
        <div className="max-w-md mx-auto text-center py-16 space-y-3">
          <AlertCircle className="h-12 w-12 mx-auto text-slate-400" />
          <h2 className="text-lg font-bold">Order Not Found</h2>
          <Link href="/market">
            <Button variant="outline">Back to Marketplace</Button>
          </Link>
        </div>
      </MarketplaceLayout>
    );
  }

  const steps = [
    { key: "PENDING_PAYMENT", label: "Pending" },
    { key: "CONFIRMED", label: "Confirmed" },
    { key: "PICKING", label: "Packing" },
    {
      key: order.fulfillment === "delivery" ? "OUT_FOR_DELIVERY" : "READY_FOR_PICKUP",
      label: order.fulfillment === "delivery" ? "Out for Delivery" : "Ready for Pickup",
    },
    { key: "COMPLETED", label: "Completed" },
  ];

  const currentStepIdx = steps.findIndex((s) => s.key === order.status);
  const isCancelled = order.status === "CANCELLED" || order.status === "EXPIRED";
  const canCancel = ["PENDING_PAYMENT", "RESERVED", "CONFIRMED"].includes(order.status);

  return (
    <MarketplaceLayout>
      <div className="max-w-2xl mx-auto space-y-6">
        <Link href="/orders" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-emerald-600 transition-colors">
          <ArrowLeft className="h-3.5 w-3.5" />
          All Orders
        </Link>

        {/* Order Header Card */}
        <Card className="rounded-3xl border-slate-200 dark:border-slate-800 shadow-sm p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Badge
                  className={
                    order.status === "COMPLETED"
                      ? "bg-emerald-600 text-white text-xs"
                      : isCancelled
                      ? "bg-red-600 text-white text-xs"
                      : "bg-indigo-600 text-white text-xs"
                  }
                >
                  {order.status.replace(/_/g, " ")}
                </Badge>
                <span className="text-xs text-slate-400 uppercase font-mono">
                  #{order.id}
                </span>
              </div>
              <h1 className="text-xl font-black text-slate-900 dark:text-white">
                {order.store_name}
              </h1>
              <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                <MapPin className="h-3.5 w-3.5 text-slate-400" />
                {order.store_address}
              </p>
            </div>

            <div className="text-right">
              <div className="text-xs text-slate-400">Total Paid</div>
              <div className="text-xl font-black text-emerald-600">
                ₹{(order.total_paise / 100).toFixed(2)}
              </div>
            </div>
          </div>

          {/* Pickup Code Hero (if pickup order) */}
          {order.pickup_code && !isCancelled && (
            <div className="p-4 rounded-2xl bg-gradient-to-tr from-emerald-500 to-teal-600 text-white flex items-center justify-between shadow-md">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-100 flex items-center gap-1.5">
                  <QrCode className="h-4 w-4" />
                  Counter Pickup Verification Code
                </div>
                <div className="text-3xl font-black tracking-widest mt-1 font-mono">
                  {order.pickup_code}
                </div>
                <p className="text-[11px] text-emerald-100 mt-1">
                  Show this code to the cashier at {order.store_name} for order handover.
                </p>
              </div>

              <Button
                variant="secondary"
                size="sm"
                onClick={handleCopyPickupCode}
                className="bg-white/20 hover:bg-white/30 text-white border-0 gap-1.5 text-xs"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy
              </Button>
            </div>
          )}

          {/* Timeline */}
          {!isCancelled ? (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <div className="flex justify-between items-center relative">
                {steps.map((st, i) => {
                  const done = currentStepIdx >= i;
                  const isCurrent = currentStepIdx === i;

                  return (
                    <div key={st.key} className="flex flex-col items-center z-10">
                      <div
                        className={`h-7 w-7 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${
                          done
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-100 dark:bg-slate-800 text-slate-400"
                        } ${isCurrent ? "ring-4 ring-emerald-500/20" : ""}`}
                      >
                        {done ? <CheckCircle2 className="h-4 w-4" /> : i + 1}
                      </div>
                      <span className={`text-[10px] mt-1.5 font-semibold text-center max-w-[65px] ${done ? "text-slate-800 dark:text-slate-200" : "text-slate-400"}`}>
                        {st.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/20 border border-red-200 text-red-800 dark:text-red-300 text-xs flex items-center gap-2">
              <XCircle className="h-4 w-4 shrink-0" />
              <span>
                This order was {order.status.toLowerCase()}. Active stock reservations have been released.
              </span>
            </div>
          )}
        </Card>

        {/* Items List Card */}
        <Card className="rounded-3xl border-slate-200 dark:border-slate-800 shadow-sm p-6 space-y-4">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Package className="h-4 w-4 text-emerald-600" />
            Order Items ({order.items?.length || 0})
          </h2>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {order.items?.map((it: any) => (
              <div key={it.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                    {it.name_snapshot}
                  </div>
                  <div className="text-slate-400 text-[11px]">
                    Qty: {it.qty} × ₹{(it.unit_price_paise / 100).toFixed(2)}
                  </div>
                </div>
                <div className="font-extrabold text-slate-900 dark:text-white">
                  ₹{(it.line_total_paise / 100).toFixed(2)}
                </div>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span>₹{(order.subtotal_paise / 100).toFixed(2)}</span>
            </div>
            {order.delivery_fee_paise > 0 && (
              <div className="flex justify-between">
                <span>Delivery Fee</span>
                <span>₹{(order.delivery_fee_paise / 100).toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between font-bold text-slate-900 dark:text-white pt-1">
              <span>Total</span>
              <span className="text-emerald-600">₹{(order.total_paise / 100).toFixed(2)}</span>
            </div>
          </div>

          {canCancel && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <Button
                variant="outline"
                size="sm"
                disabled={cancelling}
                onClick={handleCancelOrder}
                className="w-full text-red-600 border-red-200 hover:bg-red-50 text-xs"
              >
                {cancelling ? "Cancelling..." : "Cancel Order"}
              </Button>
            </div>
          )}
        </Card>
      </div>
    </MarketplaceLayout>
  );
}
