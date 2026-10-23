import React, { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  ShoppingBag,
  Store,
  ArrowRight,
  ShieldCheck,
  AlertTriangle,
  Sparkles,
  ArrowLeft,
  Trash2,
} from "lucide-react";
import { cartLineKey, useCart } from "@/contexts/CartContext";
import { isLoose, packLabel, packOptionsOf, packPricePaise } from "../lib/loose";
import { formatINR } from "../lib/format";
import { QtyStepper } from "../components/common/QtyStepper";
import { ImageWithFallback } from "../components/common/ImageWithFallback";
import { getProductDetails, getStoreProfile } from "../api/market";

export function CartPage() {
  const [, setLocation] = useLocation();
  const {
    cart,
    updateQty,
    removeFromCart,
    clearCart,
    setItemUnavailable,
    subtotalPaise,
    itemCount,
    clearAndAddToCart,
    addToCart,
  } = useCart();

  const [isValidating, setIsValidating] = useState(false);
  const [handoffNote, setHandoffNote] = useState<string | null>(null);

  // Basket handed over by a shopping agent (MCP checkout tool):
  // /cart?handoff_store=<slug>&handoff_items=<productId>:<qty>,...
  // Items are re-read from the store's live listing (price, stock); anything not listed is skipped.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const slug = params.get("handoff_store");
    const rawItems = params.get("handoff_items");
    if (!slug || !rawItems) return;
    window.history.replaceState(null, "", "/cart");

    const wanted = rawItems
      .split(",")
      .map((part) => {
        const [pid, qty] = part.split(":");
        return { productId: decodeURIComponent(pid || ""), qty: Math.max(1, Math.min(50, parseInt(qty || "1", 10) || 1)) };
      })
      .filter((w) => w.productId);

    (async () => {
      try {
        const store: any = await getStoreProfile(slug);
        const storeInfo = {
          slug: store.slug,
          name: store.name,
          id: store.id,
          deliveryFeePaise: store.delivery_fee_paise,
          minOrderPaise: store.min_order_paise,
        };
        let added = 0;
        let first = true;
        for (const w of wanted) {
          try {
            const details = await getProductDetails(w.productId);
            const offer = details.offers.find((o: any) => o.store_slug === slug);
            if (!offer || offer.availability === "out_of_stock") continue;
            const unit = offer.unit || details.product.unit;
            // Loose goods come in the store's smallest online pack (the shopper can change it)
            const pack = isLoose(unit) ? packOptionsOf(offer.pack_options)[0] : undefined;
            if (isLoose(unit) && !pack) continue;
            const item = {
              productId: w.productId,
              name: details.product.name,
              brand: details.product.brand,
              pricePaise: pack ? packPricePaise(pack, offer.price_paise, offer.price_unit_qty || 1000) : offer.price_paise,
              availability: offer.availability,
              imageUrl: details.product.images?.[0],
              ...(pack ? { packQty: pack, packLabel: packLabel(pack, unit), unit, ratePaise: offer.price_paise } : {}),
            };
            if (first) {
              clearAndAddToCart(storeInfo, item, w.qty);
              first = false;
            } else {
              addToCart(storeInfo, item, w.qty);
            }
            added++;
          } catch {
            /* product not available any more: skip */
          }
        }
        const skipped = wanted.length - added;
        setHandoffNote(
          added === 0
            ? "None of the suggested items are available at this store right now."
            : `Added ${added} item${added > 1 ? "s" : ""} from ${store.name}${skipped ? `; ${skipped} not available right now` : ""}. Check prices and quantities before checkout.`
        );
      } catch {
        setHandoffNote("This store isn't available right now, so the suggested basket couldn't be added.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Line revalidation check on mount (§6.2)
  useEffect(() => {
    if (!cart || cart.items.length === 0) return;

    setIsValidating(true);
    const checks = cart.items.map(async (item) => {
      try {
        const details = await getProductDetails(item.productId);
        const matchingOffer = (details.offers || []).find(
          (o) => o.store_slug === cart.storeSlug
        );

        if (!matchingOffer || matchingOffer.availability === "out_of_stock") {
          setItemUnavailable(item.productId, "Item is currently out of stock");
        }
      } catch {
        // ignore network hiccups
      }
    });

    Promise.all(checks).finally(() => setIsValidating(false));
  }, [cart?.storeSlug]);

  if (!cart || cart.items.length === 0) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center space-y-4">
        {handoffNote && <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-3">{handoffNote}</p>}
        <div className="w-16 h-16 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800 mx-auto">
          <ShoppingBag className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold text-slate-900">Your Cart is Empty</h2>
        <p className="text-xs sm:text-sm text-slate-500 max-w-sm mx-auto leading-relaxed">
          Looks like you haven't added anything to your cart yet. Discover fresh local groceries or ask our assistant to build your basket.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-3">
          <Link
            href="/search"
            className="px-5 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs transition-colors shadow-sm"
          >
            Continue Shopping
          </Link>
          <Link
            href="/assistant"
            className="px-5 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-50 transition-colors flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-500" />
            <span>Ask the Assistant</span>
          </Link>
        </div>
      </div>
    );
  }

  // null/undefined = this store doesn't deliver; 0 = free delivery. Fee is only added at checkout if delivery is chosen.
  const deliveryFee = cart.deliveryFeePaise;
  const minOrder = cart.minOrderPaise ?? 0;
  const isBelowMin = minOrder > 0 && subtotalPaise < minOrder;
  const totalPaise = subtotalPaise;

  const hasUnavailableItems = cart.items.some(
    (it) => it.availability === "out_of_stock"
  );

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {handoffNote && (
        <p className="text-sm text-teal-900 bg-teal-50 border border-teal-200 rounded-xl px-4 py-3" role="status">
          {handoffNote}
        </p>
      )}
      {/* Back button */}
      <div>
        <Link
          href="/search"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Continue Shopping</span>
        </Link>
      </div>

      <div className="flex flex-col lg:flex-row items-start gap-8">
        {/* Left: Cart Items List */}
        <div className="flex-1 w-full space-y-4">
          {/* Store Pill & Clear Cart */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-4 flex items-center justify-between shadow-xs">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800 font-bold shrink-0">
                <Store className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 truncate">
                  {cart.storeName}
                </h3>
                <Link
                  href={`/s/${cart.storeSlug}`}
                  className="text-xs text-teal-700 font-semibold hover:underline"
                >
                  Visit store catalog
                </Link>
              </div>
            </div>

            <button
              type="button"
              onClick={clearCart}
              className="text-xs font-semibold text-rose-600 hover:text-rose-700 flex items-center gap-1 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Empty Cart</span>
            </button>
          </div>

          {/* Min order alert if applicable */}
          {isBelowMin && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Store minimum order is <strong>{formatINR(minOrder)}</strong>. Add{" "}
                <strong>{formatINR(minOrder - subtotalPaise)}</strong> more to proceed to checkout.
              </span>
            </div>
          )}

          {/* Stock revalidation warning */}
          {hasUnavailableItems && (
            <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>
                Some items in your cart became unavailable. Please remove them to proceed.
              </span>
            </div>
          )}

          {/* Items Card */}
          <div className="bg-white rounded-2xl border border-slate-200/90 divide-y divide-slate-100 shadow-xs overflow-hidden">
            {cart.items.map((it) => {
              const isUnavailable = it.availability === "out_of_stock";
              return (
                <div
                  key={cartLineKey(it)}
                  className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                    isUnavailable ? "bg-rose-50/40" : "hover:bg-slate-50/60"
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-14 h-14 rounded-xl overflow-hidden bg-slate-100 shrink-0 border border-slate-200/80">
                      <ImageWithFallback
                        src={it.imageUrl}
                        alt={it.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0">
                      {it.brand && (
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                          {it.brand}
                        </span>
                      )}
                      <h4 className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
                        {it.name}
                      </h4>
                      <div className="text-xs font-bold text-slate-800 mt-1">
                        {it.packLabel ? `${it.packLabel} pack · ` : ""}{formatINR(it.pricePaise)} each
                      </div>
                      {isUnavailable && (
                        <span className="inline-block text-[11px] font-bold text-rose-600 mt-1">
                          Out of stock
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-6 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                    <div className="text-right hidden sm:block">
                      <span className="text-[10px] text-slate-400 block">Line Total</span>
                      <span className="text-sm font-bold text-slate-900">
                        {formatINR(it.pricePaise * it.qty)}
                      </span>
                    </div>

                    <div className="shrink-0">
                      <QtyStepper
                        qty={it.qty}
                        onChange={(q) => updateQty(cartLineKey(it), q)}
                        size="md"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Order Summary Card */}
        <div className="w-full lg:w-80 shrink-0 bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-5 sticky top-24">
          <h3 className="text-base font-bold text-slate-900 pb-3 border-b border-slate-100">
            Order Summary
          </h3>

          <div className="space-y-2.5 text-xs text-slate-600">
            <div className="flex justify-between">
              <span>Items Total ({itemCount})</span>
              <span className="font-semibold text-slate-900">
                {formatINR(subtotalPaise)}
              </span>
            </div>

            {deliveryFee != null && (
              <div className="flex justify-between">
                <span>Delivery fee (if you choose delivery)</span>
                <span className="font-semibold text-slate-900">
                  {deliveryFee === 0 ? "Free delivery" : formatINR(deliveryFee)}
                </span>
              </div>
            )}

            <div className="pt-3 border-t border-slate-200 flex justify-between text-base font-black text-slate-900">
              <span>To Pay</span>
              <span>{formatINR(totalPaise)}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setLocation("/checkout")}
            disabled={isBelowMin || hasUnavailableItems}
            className="w-full py-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-40 disabled:hover:bg-teal-700 text-white font-bold text-xs sm:text-sm transition-all shadow-md flex items-center justify-center gap-2 active:scale-98 cursor-pointer"
          >
            <span>Proceed to Checkout</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400 pt-1">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Safe & verified neighborhood fulfillment</span>
          </div>
        </div>
      </div>
    </div>
  );
}
