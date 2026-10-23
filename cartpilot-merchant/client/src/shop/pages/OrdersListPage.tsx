import React, { useState, useEffect } from "react";
import { Link } from "wouter";
import { Package, Store, Clock, ArrowRight, ArrowLeft } from "lucide-react";
import { listCustomerOrders } from "../api/orders";
import type { CustomerOrder } from "../api/types";
import { formatINR, formatDate } from "../lib/format";
import { OrderCardSkeleton } from "../components/common/Skeletons";

export function OrdersListPage() {
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    listCustomerOrders()
      .then((res) => {
        setOrders(res.orders || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const getStatusBadge = (status: CustomerOrder["status"]) => {
    const config: Record<string, { label: string; bg: string; text: string }> = {
      created: { label: "Created", bg: "bg-slate-100", text: "text-slate-700" },
      placed: { label: "Placed", bg: "bg-blue-50", text: "text-blue-700" },
      accepted: { label: "Accepted", bg: "bg-teal-50", text: "text-teal-800" },
      packed: { label: "Packed", bg: "bg-amber-50", text: "text-amber-800" },
      out_for_delivery: { label: "Out for Delivery", bg: "bg-purple-50", text: "text-purple-800" },
      completed: { label: "Delivered", bg: "bg-emerald-50", text: "text-emerald-800" },
      cancelled: { label: "Cancelled", bg: "bg-rose-50", text: "text-rose-700" },
    };

    const c = config[status] || { label: status, bg: "bg-slate-100", text: "text-slate-700" };
    return (
      <span className={`inline-flex items-center text-xs font-bold px-2.5 py-0.5 rounded-full ${c.bg} ${c.text}`}>
        {c.label}
      </span>
    );
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Back button */}
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Home</span>
        </Link>
      </div>

      <div className="border-b border-slate-200 pb-4">
        <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
          My Past Orders
        </h1>
        <p className="text-xs text-slate-500 mt-1">
          Review and track all your neighborhood store purchases
        </p>
      </div>

      {loading ? (
        <div className="space-y-3">
          <OrderCardSkeleton />
          <OrderCardSkeleton />
        </div>
      ) : orders.length === 0 ? (
        <div className="p-12 bg-white rounded-2xl border border-slate-200/90 text-center space-y-4 max-w-md mx-auto">
          <div className="w-14 h-14 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 mx-auto">
            <Package className="w-7 h-7" />
          </div>
          <h3 className="text-base font-bold text-slate-800">No Orders Yet</h3>
          <p className="text-xs text-slate-500 leading-relaxed">
            You haven't placed any orders on CartPilot yet. Start exploring local grocery stores near you!
          </p>
          <Link
            href="/search"
            className="inline-block px-5 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs transition-colors shadow-sm"
          >
            Start Shopping
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((ord) => {
            const lineCount = ord.lines?.length || 0;
            return (
              <div
                key={ord.id}
                className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-teal-500/50 transition-colors"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-xs font-bold text-slate-900">
                      #{ord.display_id || ord.id.slice(0, 8)}
                    </span>
                    {getStatusBadge(ord.status)}
                  </div>

                  {ord.store_name && (
                    <div className="flex items-center gap-1.5 text-xs text-slate-600 font-medium">
                      <Store className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">{ord.store_name}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-3 text-[11px] text-slate-400">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      <span>{formatDate(ord.created_at)}</span>
                    </span>
                    <span>•</span>
                    <span>
                      {lineCount} {lineCount === 1 ? "item" : "items"}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-5 pt-3 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                  <div className="text-right">
                    <span className="text-[10px] text-slate-400 block">Total</span>
                    <span className="text-base font-black text-slate-900">
                      {formatINR(ord.total_paise)}
                    </span>
                  </div>

                  <Link
                    href={`/orders/${ord.id}`}
                    className="px-4 py-2 rounded-xl bg-teal-50 hover:bg-teal-700 hover:text-white border border-teal-600/30 text-teal-800 font-bold text-xs transition-colors flex items-center gap-1.5 shadow-2xs"
                  >
                    <span>Track Order</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
