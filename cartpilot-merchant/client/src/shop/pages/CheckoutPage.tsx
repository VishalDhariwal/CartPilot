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
} from "lucide-react";
import { useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { createCheckoutOrder } from "../api/orders";
import { formatINR } from "../lib/format";
import { ImageWithFallback } from "../components/common/ImageWithFallback";

export function CheckoutPage() {
  const [, setLocation] = useLocation();
  const { cart, clearCart, subtotalPaise } = useCart();
  const { user, isAuthenticated } = useAuth();
  const { location: custLoc } = useCustomerLocation();

  const [fulfillmentMode, setFulfillmentMode] = useState<"delivery" | "pickup">("delivery");
  const [address, setAddress] = useState(user?.address || custLoc.address || "");
  const [pincode, setPincode] = useState(user?.pincode || custLoc.pincode || "302001");
  const [phone, setPhone] = useState(user?.phone || "+91 98765 43210");
  const [notes, setNotes] = useState("");

  const [idempotencyKey] = useState(() => `order_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`);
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

  const deliveryFee = fulfillmentMode === "delivery" ? (cart.deliveryFeePaise ?? 0) : 0;
  const totalPaise = subtotalPaise + deliveryFee;

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (fulfillmentMode === "delivery" && (!address.trim() || !pincode.trim())) {
      setError("Please provide a complete delivery address and pincode.");
      return;
    }
    if (!phone.trim()) {
      setError("Please provide a contact phone number.");
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setConflictError(null);

    try {
      const payload = {
        store_id: cart.storeId || cart.storeSlug,
        fulfillment_mode: fulfillmentMode,
        delivery_address:
          fulfillmentMode === "delivery" ? `${address}, PIN: ${pincode}` : undefined,
        contact_phone: phone,
        notes: notes.trim() || undefined,
        lines: cart.items.map((it) => ({
          product_id: it.productId,
          qty: it.qty,
          price_paise: it.pricePaise,
        })),
      };

      const order = await createCheckoutOrder(payload, idempotencyKey);
      clearCart();
      setLocation(`/orders/${order.id}`);
    } catch (err: any) {
      if (err.status === 409 || err.code === "INVENTORY_CONFLICT") {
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
                        placeholder="302001"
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
                <div key={it.productId} className="flex justify-between items-center gap-2 pt-2 first:pt-0 text-xs">
                  <div className="min-w-0 pr-2">
                    <div className="font-semibold text-slate-800 truncate">
                      {it.name}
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
