import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { Package, Store, Clock, ArrowRight, ArrowLeft, Repeat, Star } from "lucide-react";
import { listCustomerOrders } from "../api/orders";
import { getProductDetails } from "../api/market";
import { availablePacksFor, isLoose, packLabel, packPricePaise } from "../lib/loose";
import type { CustomerOrder } from "../api/types";
import { formatINR, formatDate } from "../lib/format";
import { formatOrderDisplayId } from "@/lib/order";
import { OrderCardSkeleton } from "../components/common/Skeletons";
import { useCart, CartItem } from "@/contexts/CartContext";
import { toast } from "sonner";

export function OrdersListPage() {
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const { clearAndReplaceItems } = useCart();
  const [, setLocation] = useLocation();

  useEffect(() => {
    setLoading(true);
    listCustomerOrders()
      .then((res) => {
        setOrders(res.orders || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const handleBuyAgain = async (ord: any) => {
    if (!ord.lines || ord.lines.length === 0) {
      toast.error("No items found in this order");
      return;
    }

    const cartItems: CartItem[] = [];
    let skipped = 0;

    for (const l of ord.lines) {
      try {
        const details = await getProductDetails(l.product_id);
        const offer = details.offers?.find(
          (o) => (ord.store_slug && o.store_slug === ord.store_slug) || o.store_id === ord.store_id
        );
        if (!offer || offer.availability === "out_of_stock") {
          skipped++;
          continue;
        }
        const unit = offer.unit || details.product.unit || l.unit;
        const loose = isLoose(unit);
        const validPacks = loose ? availablePacksFor(offer.pack_options, offer.available_qty) : [];
        let chosenPack: number | undefined;
        if (loose) {
          chosenPack = l.pack_qty && validPacks.includes(l.pack_qty) ? l.pack_qty : validPacks[0];
          if (!chosenPack) {
            skipped++;
            continue;
          }
        }
        cartItems.push({
          productId: l.product_id,
          name: details.product.name || l.product_name,
          pricePaise: chosenPack
            ? packPricePaise(chosenPack, offer.price_paise, offer.price_unit_qty || 1000)
            : offer.price_paise,
          qty: l.qty || 1,
          packQty: chosenPack,
          packLabel: chosenPack ? packLabel(chosenPack, unit) : undefined,
          unit,
          availability: offer.availability,
        });
      } catch {
        skipped++;
      }
    }

    if (cartItems.length === 0) {
      toast.error("None of the items from this order are currently available online.");
      return;
    }

    clearAndReplaceItems(
      {
        slug: ord.store_slug || ord.store_id,
        name: ord.store_name || "Local Store",
        id: ord.store_id,
      },
      cartItems
    );

    toast.success(
      `Re-added ${cartItems.length} item${cartItems.length === 1 ? "" : "s"} to cart${
        skipped ? ` (${skipped} currently unavailable skipped)` : ""
      }`
    );
    setLocation("/cart");
  };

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
          Review, rate, reorder, or track all your neighborhood store purchases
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
          {orders.map((ord: any) => {
            const lineCount = ord.line_count || ord.item_count || ord.lines?.length || ord.items?.length || 1;
            const isCompleted = ord.status?.toLowerCase() === "completed";
            const uniformId = formatOrderDisplayId(ord);

            return (
              <div
                key={ord.id}
                className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-teal-500/50 transition-colors"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-xs font-bold text-slate-900">
                      {uniformId}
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

                  {/* Actions for completed orders: Buy again & Rate */}
                  {isCompleted && (
                    <div className="flex items-center gap-2 pt-1.5">
                      <button
                        type="button"
                        onClick={() => handleBuyAgain(ord)}
                        className="px-2.5 py-1 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 text-xs font-bold inline-flex items-center gap-1 transition-colors"
                      >
                        <Repeat className="w-3 h-3 text-teal-600" />
                        Buy again
                      </button>

                      <Link
                        href={`/orders/${ord.id}`}
                        className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold inline-flex items-center gap-1 transition-colors"
                      >
                        <Star className="w-3 h-3 text-amber-500 fill-amber-500" />
                        Rate
                      </Link>
                    </div>
                  )}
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
