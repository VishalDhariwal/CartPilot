import React from "react";
import { Link } from "wouter";
import { ShoppingBag, Store, ArrowRight, ShieldCheck } from "lucide-react";
import { cartLineKey, useCart } from "@/contexts/CartContext";
import { formatINR } from "../lib/format";
import { QtyStepper } from "../components/common/QtyStepper";
import { ImageWithFallback } from "../components/common/ImageWithFallback";

export function AssistantCartPanel() {
  const { cart, updateQty, subtotalPaise, itemCount } = useCart();

  // null/undefined = store doesn't deliver; 0 = free delivery
  const deliveryFee = cart?.deliveryFeePaise;
  const totalPaise = subtotalPaise;

  return (
    <div className="w-80 shrink-0 bg-white border border-slate-200/90 rounded-2xl p-4 flex flex-col justify-between shadow-xs h-[calc(100vh-140px)] sticky top-20">
      <div>
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800">
              <ShoppingBag className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Live Shared Cart</h3>
              <p className="text-[11px] text-slate-400">
                {itemCount} {itemCount === 1 ? "item" : "items"}
              </p>
            </div>
          </div>

          <Link
            href="/cart"
            className="text-xs font-semibold text-teal-700 hover:underline"
          >
            Full Cart
          </Link>
        </div>

        {/* Store Banner */}
        {cart && (
          <div className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-xl flex items-center gap-2 text-xs mb-3">
            <Store className="w-4 h-4 text-teal-700 shrink-0" />
            <div className="min-w-0">
              <span className="font-semibold text-slate-800 block truncate">
                {cart.storeName}
              </span>
              <span className="text-[10px] text-slate-400">Single store fulfillment</span>
            </div>
          </div>
        )}

        {/* Cart items list */}
        {!cart || cart.items.length === 0 ? (
          <div className="py-12 text-center text-slate-400 space-y-2">
            <ShoppingBag className="w-8 h-8 mx-auto text-slate-300" />
            <p className="text-xs font-medium">Your shared cart is empty</p>
            <p className="text-[11px] text-slate-400 max-w-[200px] mx-auto">
              Items recommended by the assistant will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5 max-h-[calc(100vh-430px)] overflow-y-auto pr-1 divide-y divide-slate-100">
            {cart.items.map((it) => (
              <div
                key={cartLineKey(it)}
                className="flex items-center justify-between gap-2 pt-2 first:pt-0"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-9 h-9 rounded-lg overflow-hidden bg-slate-100 shrink-0 border border-slate-200/70">
                    <ImageWithFallback
                      src={it.imageUrl}
                      alt={it.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-xs font-medium text-slate-800 truncate max-w-[120px]">
                      {it.name}{it.packLabel ? ` (${it.packLabel})` : ""}
                    </h5>
                    <div className="text-[11px] font-bold text-slate-900">
                      {formatINR(it.pricePaise)}
                    </div>
                  </div>
                </div>

                <div className="shrink-0">
                  <QtyStepper
                    qty={it.qty}
                    onChange={(q) => updateQty(cartLineKey(it), q)}
                    size="sm"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer & Checkout */}
      {cart && cart.items.length > 0 && (
        <div className="pt-3 border-t border-slate-100 space-y-3">
          <div className="space-y-1 text-xs text-slate-600">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="font-semibold text-slate-800">
                {formatINR(subtotalPaise)}
              </span>
            </div>
            {deliveryFee != null && (
              <div className="flex justify-between">
                <span>Delivery (if chosen)</span>
                <span>{deliveryFee === 0 ? "Free delivery" : formatINR(deliveryFee)}</span>
              </div>
            )}
            <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-100 text-sm">
              <span>Total</span>
              <span>{formatINR(totalPaise)}</span>
            </div>
          </div>

          <Link
            href="/checkout"
            className="w-full py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs transition-colors shadow-sm flex items-center justify-center gap-1.5 text-center active:scale-95"
          >
            <span>Proceed to Checkout</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>

          <div className="flex items-center justify-center gap-1 text-[10px] text-slate-400">
            <ShieldCheck className="w-3 h-3 text-emerald-600" />
            <span>Guaranteed in-stock reservation</span>
          </div>
        </div>
      )}
    </div>
  );
}
