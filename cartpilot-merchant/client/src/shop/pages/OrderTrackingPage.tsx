import React, { useState, useEffect } from "react";
import { useParams, Link } from "wouter";
import {
  Package,
  Store,
  MapPin,
  Clock,
  CheckCircle2,
  Bike,
  XCircle,
  ArrowLeft,
  Phone,
} from "lucide-react";
import { getOrderDetails, cancelOrder } from "../api/orders";
import type { CustomerOrder } from "../api/types";
import { formatINR, formatDate } from "../lib/format";

const ORDER_STEPS = [
  { key: "placed", label: "Order Placed", desc: "Order received by platform" },
  { key: "accepted", label: "Accepted", desc: "Confirmed by merchant" },
  { key: "packed", label: "Packed", desc: "Bagged and ready for dispatch" },
  { key: "out_for_delivery", label: "Out for Delivery", desc: "Courier on the way" },
  { key: "completed", label: "Delivered", desc: "Delivered safely" },
];

export function OrderTrackingPage() {
  const params = useParams<{ id: string }>();
  const orderId = params.id;

  const [order, setOrder] = useState<CustomerOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchOrder = () => {
    if (!orderId) return;
    getOrderDetails(orderId)
      .then((data) => setOrder(data))
      .catch((err) => setError(err.message || "Failed to load order."))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchOrder();
    // Poll every 8s for live tracking
    const timer = setInterval(fetchOrder, 8000);
    return () => clearInterval(timer);
  }, [orderId]);

  const handleCancel = async () => {
    if (!orderId || !confirm("Are you sure you want to cancel this order?")) return;
    setCancelling(true);
    try {
      await cancelOrder(orderId);
      fetchOrder();
    } catch (err: any) {
      alert(err.message || "Could not cancel order.");
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center text-slate-400">
        Loading live tracking status...
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center space-y-4">
        <h3 className="text-lg font-bold text-slate-800">Order Not Found</h3>
        <p className="text-xs text-slate-500">{error || "Unable to find tracking information."}</p>
        <Link
          href="/orders"
          className="inline-block px-4 py-2 rounded-xl bg-teal-700 text-white font-bold text-xs"
        >
          View All Orders
        </Link>
      </div>
    );
  }

  const isCancelled = order.status === "cancelled";
  const stepIdxMap: Record<string, number> = {
    created: 0,
    placed: 0,
    accepted: 1,
    packed: 2,
    out_for_delivery: 3,
    completed: 4,
  };
  const currentStepIdx = isCancelled ? -1 : stepIdxMap[order.status] ?? 0;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Back button */}
      <div>
        <Link
          href="/orders"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to All Orders</span>
        </Link>
      </div>

      {/* Top Header Card */}
      <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-bold text-slate-900">
                Order #{order.display_id || order.id.slice(0, 8)}
              </span>
              {isCancelled ? (
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-700">
                  Cancelled
                </span>
              ) : (
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800">
                  {order.status.replace("_", " ").toUpperCase()}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              <span>Placed on {formatDate(order.created_at)}</span>
            </p>
          </div>

          {(order.status === "placed" || order.status === "created") && (
            <button
              type="button"
              disabled={cancelling}
              onClick={handleCancel}
              className="self-start sm:self-auto px-3.5 py-1.5 rounded-xl border border-rose-200 text-rose-700 hover:bg-rose-50 font-bold text-xs transition-colors"
            >
              {cancelling ? "Cancelling..." : "Cancel Order"}
            </button>
          )}
        </div>

        {/* Visual Stepper */}
        {!isCancelled ? (
          <div className="py-2">
            <div className="grid grid-cols-5 gap-2 relative">
              {ORDER_STEPS.map((step, idx) => {
                const isDone = idx <= currentStepIdx;
                const isCurrent = idx === currentStepIdx;

                return (
                  <div key={step.key} className="flex flex-col items-center text-center relative z-10">
                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-xs transition-all shadow-xs ${
                        isDone
                          ? "bg-teal-700 text-white ring-4 ring-teal-50"
                          : "bg-slate-100 text-slate-400"
                      }`}
                    >
                      {isDone ? (
                        <CheckCircle2 className="w-5 h-5 stroke-[2.5]" />
                      ) : (
                        <span>{idx + 1}</span>
                      )}
                    </div>
                    <span
                      className={`text-[11px] font-bold mt-2 ${
                        isCurrent
                          ? "text-teal-900"
                          : isDone
                          ? "text-slate-800"
                          : "text-slate-400"
                      }`}
                    >
                      {step.label}
                    </span>
                    <span className="text-[10px] text-slate-400 hidden sm:block mt-0.5">
                      {step.desc}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex items-center gap-3 text-xs text-rose-800">
            <XCircle className="w-5 h-5 text-rose-600 shrink-0" />
            <span>This order was cancelled. Any authorized payment holds will be released back immediately.</span>
          </div>
        )}
      </div>

      {/* Details Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Store & Delivery Info */}
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Fulfillment Info
          </h4>

          {order.store_name && (
            <div className="flex items-start gap-3 text-xs">
              <Store className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-slate-900 block">{order.store_name}</span>
                <span className="text-slate-500">Merchant Store Partner</span>
              </div>
            </div>
          )}

          {order.delivery_address && (
            <div className="flex items-start gap-3 text-xs pt-2 border-t border-slate-100">
              <MapPin className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-slate-900 block">Delivery Address</span>
                <span className="text-slate-600 leading-relaxed">{order.delivery_address}</span>
              </div>
            </div>
          )}

          {order.contact_phone && (
            <div className="flex items-center gap-3 text-xs pt-2 border-t border-slate-100">
              <Phone className="w-4 h-4 text-teal-700 shrink-0" />
              <div>
                <span className="text-slate-500">Contact: </span>
                <span className="font-semibold text-slate-800">{order.contact_phone}</span>
              </div>
            </div>
          )}
        </div>

        {/* Ordered Lines & Total */}
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Ordered Items ({order.lines?.length || 0})
          </h4>

          <div className="space-y-2.5 max-h-52 overflow-y-auto divide-y divide-slate-100 pr-1">
            {(order.lines || []).map((l, i) => (
              <div key={i} className="flex justify-between items-center gap-2 pt-2 first:pt-0 text-xs">
                <div className="min-w-0 pr-2">
                  <div className="font-semibold text-slate-900 truncate">
                    {l.product_name}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {l.qty} × {formatINR(l.unit_price_paise)}
                  </div>
                </div>
                <div className="font-bold text-slate-900 shrink-0">
                  {formatINR(l.total_paise || l.unit_price_paise * l.qty)}
                </div>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs text-slate-600">
            <div className="flex justify-between">
              <span>Items Subtotal</span>
              <span className="font-semibold text-slate-800">{formatINR(order.subtotal_paise)}</span>
            </div>
            <div className="flex justify-between">
              <span>Delivery Fee</span>
              <span className="font-semibold text-slate-800">{formatINR(order.delivery_fee_paise)}</span>
            </div>
            <div className="flex justify-between text-base font-black text-slate-900 pt-2 border-t border-slate-200">
              <span>Total Paid</span>
              <span>{formatINR(order.total_paise)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
