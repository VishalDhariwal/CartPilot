import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import {
  ShieldCheck,
  Bike,
  ShoppingBag,
  MapPin,
  Phone,
  AlertCircle,
  Loader2,
  CheckCircle2,
  ArrowLeft,
  Banknote,
  CreditCard,
} from "lucide-react";
import { cartLineKey, useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { createCheckoutOrder, confirmTestPayment, type CreateOrderPayload } from "../api/orders";
import { useCustomerAuth } from "../hooks/useCustomerAuth";
import { formatINR } from "../lib/format";
import { ImageWithFallback } from "../components/common/ImageWithFallback";
import { formatOrderDisplayId } from "@/lib/order";
import { toast } from "sonner";

export function CheckoutPage() {
  const [, setLocation] = useLocation();
  const { cart, clearCart, subtotalPaise } = useCart();
  const { user, isAuthenticated } = useAuth();
  const { location: custLoc, isDefaultLocation } = useCustomerLocation();

  const { requireCustomerAuth } = useCustomerAuth();

  // Delivery is only offered when the store really delivers (fee is null otherwise; 0 = free).
  const deliveryOffered = cart?.deliveryFeePaise != null;
  // The location used for distance/radius must be one the customer actually set, not the app default.
  const hasRealLocation = !isDefaultLocation;

  const [fulfillmentMode, setFulfillmentMode] = useState<"delivery" | "pickup">(
    deliveryOffered ? "delivery" : "pickup"
  );
  const [address, setAddress] = useState(user?.address || (hasRealLocation ? custLoc.address : "") || "");
  const [pincode, setPincode] = useState(user?.pincode || (hasRealLocation ? custLoc.pincode : "") || "");
  const [phone, setPhone] = useState(user?.phone || "");
  const [notes, setNotes] = useState("");
  const [paymentMode, setPaymentMode] = useState<"cash" | "online">("cash");

  // One key per checkout attempt, so a double click can't create two orders.
  const [idempotencyKey] = useState(() => `ord_req_${crypto.randomUUID()}`);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);

  if (!cart || cart.items.length === 0) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center space-y-4">
        <h2 className="text-xl font-bold text-slate-800">Your Cart is Empty</h2>
        <p className="text-xs text-slate-500">
          Please add items to your cart before proceeding to checkout.
        </p>
        <Link
          href="/search"
          className="inline-block px-5 py-2.5 rounded-xl bg-teal-700 text-white font-bold text-xs"
        >
          Browse Catalog
        </Link>
      </div>
    );
  }

  // Estimate only: the server re-prices every line and returns the authoritative total.
  const deliveryFee = fulfillmentMode === "delivery" ? (cart.deliveryFeePaise ?? 0) : 0;
  const totalPaise = subtotalPaise + deliveryFee;

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    // Orders need a logged-in customer (backend rejects anonymous orders).
    if (!requireCustomerAuth("/checkout")) return;

    if (fulfillmentMode === "delivery") {
      if (!deliveryOffered) {
        setError("This store does not deliver. Please choose store pickup.");
        return;
      }
      if (!hasRealLocation) {
        setError("Set your delivery location first (location picker at the top of the page) so we can check the store's delivery radius.");
        return;
      }
      if (!address.trim() || !pincode.trim()) {
        setError("Please provide a complete delivery address and pincode.");
        return;
      }
    }
    if (!phone.trim()) {
      setError("Please provide a contact phone number.");
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setConflictError(null);

    try {
      // Resolve store slug with fallback for carts where storeSlug was unset
      let resolvedStoreSlug = cart.storeSlug;
      if (!resolvedStoreSlug || resolvedStoreSlug === "undefined") {
        resolvedStoreSlug = (cart as any).store_slug || (cart as any).store?.slug;
        if (!resolvedStoreSlug && cart.items.length > 0) {
          try {
            const prodRes: any = await fetch(`/api/market/products/${cart.items[0].productId}`).then((r) => r.json());
            resolvedStoreSlug = prodRes?.offers?.[0]?.store_slug || prodRes?.product?.store_slug;
          } catch (e) {
            console.warn("Could not auto-resolve store slug:", e);
          }
        }
      }

      // Matches backend CreateOrderRequest (backend/orders/routes_customer.py).
      // No prices are sent: the server is authoritative for price, delivery fee and total.
      const payload: CreateOrderPayload = {
        store_slug: resolvedStoreSlug || undefined,
        store_id: cart.storeId,
        fulfillment: fulfillmentMode,
        items: cart.items.map((it) => ({ product_id: it.productId, qty: it.qty, pack_qty: it.packQty })),
        idempotency_key: idempotencyKey,
        phone: phone.trim(),
        notes: notes.trim() || undefined,
        delivery_address:
          fulfillmentMode === "delivery"
            ? { address: address.trim(), pincode: pincode.trim(), lat: custLoc.lat, lng: custLoc.lng }
            : undefined,
      };

      const res = await createCheckoutOrder(payload, idempotencyKey);
      const order = res.order;

      // Confirm payment/order so it immediately transitions to CONFIRMED and reflects on the store portal!
      try {
        await confirmTestPayment(order.id);
      } catch (payErr) {
        console.warn("Payment confirmation notice:", payErr);
      }

      // Floating notification to the right side which automatically disappears in 5 seconds
      const uniformOrderId = formatOrderDisplayId(order, cart.storeSlug || cart.storeName);
      toast.success(`🎉 Order ${uniformOrderId} Placed Successfully!`, {
        description: `Total: ${formatINR((order.total_paise || totalPaise) / 100)}. Sent directly to store counter.`,
        duration: 5000,
        position: "top-right",
      });

      // Broadcast new order to vendor portal tabs
      try {
        const channel = new BroadcastChannel("cartpilot_orders_channel");
        channel.postMessage({
          type: "NEW_ORDER",
          orderId: order.id,
          storeId: order.store_id || cart.storeId,
          shortCode: uniformOrderId,
          totalPaise: order.total_paise || totalPaise,
        });
        channel.close();
      } catch {}

      window.dispatchEvent(
        new CustomEvent("cartpilot-order-placed", { detail: { order } })
      );

      clearCart();
      setLocation(`/orders/${order.id}`);
    } catch (err: any) {
      if (err.status === 409 || err.code === "INVENTORY_CONFLICT" || err.code === "INSUFFICIENT_STOCK") {
        setConflictError(
          err.message ||
            "Inventory or price has changed for items in your cart. Please review your cart and retry."
        );
      } else {
        setError(err.message || "Failed to place order. Please try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Back button */}
      <div>
        <Link
          href="/cart"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Cart</span>
        </Link>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left 2 Cols: Form */}
        <div className="lg:col-span-2 space-y-6">
          <form onSubmit={handleSubmitOrder} className="space-y-6">
            {/* Fulfillment Mode Toggle */}
            <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-bold text-slate-900">
                1. Select Fulfillment Mode
              </h3>

              <div className="grid grid-cols-2 gap-3">
                {deliveryOffered && (
                <button
                  type="button"
                  onClick={() => setFulfillmentMode("delivery")}
                  className={`p-3.5 rounded-xl border flex items-center gap-3 transition-all text-left ${
                    fulfillmentMode === "delivery"
                      ? "border-teal-700 bg-teal-50 text-teal-950 font-bold"
                      : "border-slate-200 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <Bike className="w-5 h-5 text-teal-700" />
                  <div>
                    <div className="text-xs">Home Delivery</div>
                    <div className="text-[11px] text-slate-400 font-normal">
                      Delivery fee: {cart.deliveryFeePaise === 0 ? "Free delivery" : formatINR(cart.deliveryFeePaise ?? 0)}
                    </div>
                  </div>
                </button>
                )}

                <button
                  type="button"
                  onClick={() => setFulfillmentMode("pickup")}
                  className={`p-3.5 rounded-xl border flex items-center gap-3 transition-all text-left ${
                    fulfillmentMode === "pickup"
                      ? "border-teal-700 bg-teal-50 text-teal-950 font-bold"
                      : "border-slate-200 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <ShoppingBag className="w-5 h-5 text-teal-700" />
                  <div>
                    <div className="text-xs">Store Pickup</div>
                    <div className="text-[11px] text-slate-400 font-normal">
                      Free pickup at store counter
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* Delivery / Contact Details */}
            <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
              <h3 className="text-sm font-bold text-slate-900">
                2. Contact & Delivery Details
              </h3>

              <div className="space-y-3 text-xs">
                {fulfillmentMode === "delivery" && (
                  <div className="grid grid-cols-3 gap-3">
                    <div className="col-span-2 space-y-1">
                      <label className="font-semibold text-slate-700">Delivery Address</label>
                      <input
                        type="text"
                        required
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="House / Flat No., Colony, Street"
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-teal-600 focus:bg-white"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="font-semibold text-slate-700">Pincode</label>
                      <input
                        type="text"
                        required
                        value={pincode}
                        onChange={(e) => setPincode(e.target.value)}
                        placeholder="6-digit pincode"
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-teal-600 focus:bg-white"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="font-semibold text-slate-700">Phone Number (For Order Updates)</label>
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-teal-600 focus:bg-white"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-slate-700">Special Instructions / Notes</label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. Leave package at security, call on arrival"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-teal-600 focus:bg-white"
                  />
                </div>
              </div>
            </div>

            {/* Payment Method Selection */}
            <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-bold text-slate-900">
                3. Payment Method
              </h3>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => setPaymentMode("cash")}
                  className={`p-3.5 rounded-xl border flex items-center gap-3 transition-all text-left ${
                    paymentMode === "cash"
                      ? "border-teal-700 bg-teal-50 text-teal-950 font-bold"
                      : "border-slate-200 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <Banknote className="w-5 h-5 text-teal-700 shrink-0" />
                  <div>
                    <div className="text-xs font-bold">
                      {fulfillmentMode === "delivery" ? "Cash on Delivery (COD)" : "Pay at Store Counter"}
                    </div>
                    <div className="text-[11px] text-slate-500 font-normal">
                      Pay via Cash or UPI on arrival
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentMode("online")}
                  className={`p-3.5 rounded-xl border flex items-center gap-3 transition-all text-left ${
                    paymentMode === "online"
                      ? "border-teal-700 bg-teal-50 text-teal-950 font-bold"
                      : "border-slate-200 text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <CreditCard className="w-5 h-5 text-teal-700 shrink-0" />
                  <div>
                    <div className="text-xs font-bold">Online Payment / UPI</div>
                    <div className="text-[11px] text-slate-500 font-normal">
                      Instant verification (Test Mode)
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* Error notifications */}
            {conflictError && (
              <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-950 space-y-2">
                <div className="flex items-center gap-2 font-bold">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>Inventory Update Conflict (409)</span>
                </div>
                <p>{conflictError}</p>
                <Link
                  href="/cart"
                  className="inline-block font-bold text-teal-800 underline"
                >
                  Return to Cart to review latest prices & quantities
                </Link>
              </div>
            )}

            {error && (
              <div className="p-4 bg-rose-50 border border-rose-300 rounded-xl text-xs text-rose-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Place Order Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-4 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-black text-sm transition-all shadow-md flex items-center justify-center gap-2 active:scale-98 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Securing stock & creating order...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Place Order • {formatINR(totalPaise)}</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* Right Col: Order Summary */}
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h4 className="text-sm font-bold text-slate-900">
                Fulfilling Store
              </h4>
              <p className="text-xs text-teal-700 font-semibold mt-0.5">
                {cart.storeName}
              </p>
            </div>

            {/* Line items list */}
            <div className="space-y-2.5 max-h-56 overflow-y-auto divide-y divide-slate-100 pr-1">
              {cart.items.map((it) => (
                <div key={cartLineKey(it)} className="flex justify-between items-center gap-2 pt-2 first:pt-0 text-xs">
                  <div className="min-w-0 pr-2">
                    <div className="font-semibold text-slate-800 truncate">
                      {it.name}{it.packLabel ? ` (${it.packLabel})` : ""}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {it.qty} × {formatINR(it.pricePaise)}
                    </div>
                  </div>
                  <div className="font-bold text-slate-900 shrink-0">
                    {formatINR(it.pricePaise * it.qty)}
                  </div>
                </div>
              ))}
            </div>

            {/* Totals */}
            <div className="pt-3 border-t border-slate-100 space-y-2 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="font-semibold text-slate-800">{formatINR(subtotalPaise)}</span>
              </div>
              <div className="flex justify-between">
                <span>{fulfillmentMode === "delivery" ? "Delivery Fee" : "Store Pickup"}</span>
                <span className="font-semibold text-slate-800">
                  {fulfillmentMode === "delivery" ? (deliveryFee === 0 ? "FREE" : formatINR(deliveryFee)) : "FREE"}
                </span>
              </div>
              <div className="flex justify-between text-base font-black text-slate-900 pt-2 border-t border-slate-200">
                <span>Total</span>
                <span>{formatINR(totalPaise)}</span>
              </div>
            </div>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center gap-3 text-xs text-slate-600">
            <ShieldCheck className="w-5 h-5 text-teal-700 shrink-0" />
            <span>
              Real-time inventory lock prevents stock overselling and order cancellations.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
