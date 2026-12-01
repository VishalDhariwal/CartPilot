import React from "react";
import { Link } from "wouter";
import { ShoppingBag, X, Store, ArrowRight, ShieldCheck, Sparkles } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cartLineKey, useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import { formatINR } from "../../lib/format";
import { QtyStepper } from "../common/QtyStepper";
import { ImageWithFallback } from "../common/ImageWithFallback";

interface MiniCartDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MiniCartDrawer({ open, onOpenChange }: MiniCartDrawerProps) {
  const { cart, updateQty, subtotalPaise, itemCount } = useCart();
  const { isAuthenticated } = useAuth();

  // null/undefined = store doesn't deliver; 0 = free delivery
  const deliveryFee = cart?.deliveryFeePaise;
  const minOrder = cart?.minOrderPaise || 0;
  const isBelowMin = minOrder > 0 && subtotalPaise < minOrder;
  const totalPaise = subtotalPaise;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md bg-white p-0 flex flex-col justify-between z-50">
        {/* Header */}
        <SheetHeader className="p-4 border-b border-slate-100 flex flex-row items-center justify-between space-y-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800">
              <ShoppingBag className="w-4 h-4" />
            </div>
            <div>
              <SheetTitle className="text-base font-bold text-slate-900">
                Shopping Cart
              </SheetTitle>
              <div className="text-xs text-slate-500">
                {itemCount} {itemCount === 1 ? "item" : "items"}
              </div>
            </div>
          </div>
        </SheetHeader>

        {/* Content */}
        {!cart || cart.items.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="w-16 h-16 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 mb-4">
              <ShoppingBag className="w-8 h-8" />
            </div>
            <h3 className="text-base font-bold text-slate-800 mb-1">
              Your cart is empty
            </h3>
            <p className="text-xs text-slate-500 mb-6 max-w-xs">
              Explore products from local stores or ask our AI assistant to build your basket.
            </p>
            <div className="flex flex-col gap-2 w-full max-w-xs">
              <Link
                href="/search"
                onClick={() => onOpenChange(false)}
                className="w-full py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-semibold text-xs transition-colors shadow-sm text-center"
              >
                Browse Catalog
              </Link>
              {isAuthenticated && (
                <Link
                  href="/assistant"
                  onClick={() => onOpenChange(false)}
                  className="w-full py-2.5 rounded-lg border border-slate-200 text-slate-700 font-semibold text-xs hover:bg-slate-50 transition-colors flex items-center justify-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  <span>Ask AI Assistant</span>
                </Link>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 p-4 space-y-3">
            {/* Store Banner */}
            <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <Store className="w-4 h-4 text-teal-700" />
                <span className="font-semibold text-slate-800">
                  {cart.storeName}
                </span>
              </div>
              <Link
                href={`/s/${cart.storeSlug}`}
                onClick={() => onOpenChange(false)}
                className="text-[11px] font-semibold text-teal-700 hover:underline"
              >
                View Store
              </Link>
            </div>

            {/* Min order alert if below */}
            {isBelowMin && (
              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
                Add <strong>{formatINR(minOrder - subtotalPaise)}</strong> more to reach the store minimum order of {formatINR(minOrder)}.
              </div>
            )}

            {/* Items list */}
            <div className="space-y-3 pt-2">
              {cart.items.map((it) => (
                <div
                  key={cartLineKey(it)}
                  className="flex items-center justify-between gap-3 p-2 rounded-lg hover:bg-slate-50/70 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded-lg overflow-hidden bg-slate-100 shrink-0 border border-slate-200/70">
                      <ImageWithFallback
                        src={it.imageUrl}
                        alt={it.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-xs font-semibold text-slate-900 truncate">
                        {it.name}{it.packLabel ? ` (${it.packLabel})` : ""}
                      </h5>
                      <div className="text-xs font-bold text-slate-800 mt-0.5">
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
          </div>
        )}

        {/* Footer */}
        {cart && cart.items.length > 0 && (
          <div className="p-4 border-t border-slate-100 bg-slate-50/50 space-y-3">
            <div className="space-y-1.5 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="font-semibold text-slate-900">
                  {formatINR(subtotalPaise)}
                </span>
              </div>
              {deliveryFee != null && (
                <div className="flex justify-between">
                  <span>Delivery fee (if you choose delivery)</span>
                  <span>{deliveryFee === 0 ? "Free delivery" : formatINR(deliveryFee)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-bold text-slate-900 pt-1.5 border-t border-slate-200">
                <span>Total Amount</span>
                <span>{formatINR(totalPaise)}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <Link
                href="/cart"
                onClick={() => onOpenChange(false)}
                className="py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-100 transition-colors text-center"
              >
                View Full Cart
              </Link>

              <Link
                href="/checkout"
                onClick={() => onOpenChange(false)}
                className="py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs transition-colors shadow-sm flex items-center justify-center gap-1.5 text-center"
              >
                <span>Checkout</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
