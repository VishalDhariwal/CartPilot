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
  Banknote,
  CreditCard,
  Loader2,
  MapPin,
  Phone,
  Bike,
} from "lucide-react";
import { cartLineKey, useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { createCheckoutOrder, confirmTestPayment, type CreateOrderPayload } from "../api/orders";
import { formatOrderDisplayId } from "@/lib/order";
import { availablePacksFor, isLoose, packLabel, packOptionsOf, packPricePaise } from "../lib/loose";
import { formatINR } from "../lib/format";
import { QtyStepper } from "../components/common/QtyStepper";
import { ImageWithFallback } from "../components/common/ImageWithFallback";
import { getProductDetails, getStoreProfile } from "../api/market";
import { toast } from "sonner";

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
  const { user, isAuthenticated } = useAuth();
  const { location: custLoc } = useCustomerLocation();

  const [isValidating, setIsValidating] = useState(false);
  const [handoffNote, setHandoffNote] = useState<string | null>(null);

  // In-cart checkout state
  const deliveryOffered = cart?.deliveryFeePaise != null;
  const [fulfillmentMode, setFulfillmentMode] = useState<"pickup" | "delivery">("pickup");
  const [contactPhone, setContactPhone] = useState(user?.phone || "");
  const [deliveryAddress, setDeliveryAddress] = useState(user?.address || "");
  const [deliveryPincode, setDeliveryPincode] = useState(user?.pincode || "");
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState<"cash" | "online" | null>(null);

  // Synchronize contact phone when user session loads
  useEffect(() => {
    if (user?.phone && !contactPhone) {
      setContactPhone(user.phone);
    }
  }, [user?.phone, contactPhone]);

  // Basket handed over by a shopping agent (MCP checkout tool):
  // /cart?handoff_store=<slug>&handoff_items=<productId>:<qty>,...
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
  }, []);

  // Line revalidation check on mount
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
        } else if (isLoose(matchingOffer.unit || item.unit)) {
          const validPacks = availablePacksFor(matchingOffer.pack_options, matchingOffer.available_qty);
          if (!item.packQty || !validPacks.includes(item.packQty)) {
            setItemUnavailable(item.productId, "Selected pack size is no longer available online");
          } else if (
            matchingOffer.available_qty !== null &&
            matchingOffer.available_qty !== undefined &&
            item.packQty * item.qty > matchingOffer.available_qty
          ) {
            setItemUnavailable(item.productId, "Requested quantity exceeds store stock");
          }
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
          {isAuthenticated && (
            <Link
              href="/assistant"
              className="px-5 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-50 transition-colors flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-500" />
              <span>Ask the Assistant</span>
            </Link>
          )}
        </div>
      </div>
    );
  }

  const [storeMinOrder, setStoreMinOrder] = useState<number | null>(null);

  useEffect(() => {
    const slug = cart?.storeSlug || (cart as any)?.store_slug;
    if (slug) {
      getStoreProfile(slug)
        .then((s: any) => {
          if (s?.min_order_paise != null) {
            setStoreMinOrder(s.min_order_paise);
          }
        })
        .catch(() => {});
    }
  }, [cart?.storeSlug]);

  const deliveryFee = fulfillmentMode === "delivery" ? (cart.deliveryFeePaise ?? 0) : 0;
  const minOrder = cart.minOrderPaise ?? storeMinOrder ?? 0;
  const isBelowMin = minOrder > 0 && subtotalPaise < minOrder;
  const totalPaise = subtotalPaise + deliveryFee;

  const hasUnavailableItems = cart.items.some(
    (it) => it.availability === "out_of_stock" || Boolean(it.unavailableReason)
  );

  // In-cart Direct Checkout Handler
  const handlePlaceOrder = async (mode: "cash" | "online") => {
    if (!isAuthenticated) {
      toast.info("Please log in to complete your order");
      setLocation("/login?redirect=/cart");
      return;
    }

    if (isSubmitting) return;

    if (fulfillmentMode === "delivery") {
      if (!deliveryAddress.trim() || !deliveryPincode.trim()) {
        toast.error("Please provide delivery address and pincode for doorstep delivery");
        return;
      }
    }

    const finalPhone = contactPhone.trim() || user?.phone || "";
    if (!finalPhone) {
      toast.error("Please provide a contact phone number for order updates");
      return;
    }

    setIsSubmitting(mode);
    try {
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

      const isCash = mode === "cash";
      const idempotencyKey = `ord_cart_${crypto.randomUUID()}`;
      const payload: CreateOrderPayload = {
        store_slug: resolvedStoreSlug || undefined,
        store_id: cart.storeId,
        fulfillment: fulfillmentMode,
        payment_method: isCash ? (fulfillmentMode === "pickup" ? "pay_at_store" : "cod") : "online",
        items: cart.items.map((it) => ({
          product_id: it.productId,
          qty: it.qty,
          pack_qty: it.packQty,
        })),
        idempotency_key: idempotencyKey,
        phone: finalPhone,
        notes: notes.trim() || undefined,
        delivery_address:
          fulfillmentMode === "delivery"
            ? { address: deliveryAddress.trim(), pincode: deliveryPincode.trim(), lat: custLoc.lat, lng: custLoc.lng }
            : undefined,
      };

      const res = await createCheckoutOrder(payload, idempotencyKey);
      const order = res.order;

      if (mode === "online") {
        try {
          await confirmTestPayment(order.id);
        } catch (payErr) {
          console.warn("Online payment confirmation notice:", payErr);
        }
      }

      const uniformOrderId = formatOrderDisplayId(order, resolvedStoreSlug || cart.storeSlug || cart.storeName);
      toast.success(
        mode === "cash"
          ? `🎉 Order ${uniformOrderId} Placed! ${fulfillmentMode === "delivery" ? "Cash on Delivery" : "Pay at Store Counter"}`
          : `🎉 Order ${uniformOrderId} Paid & Confirmed!`,
        {
          description: `Total: ${formatINR(order.total_paise || totalPaise)}. Sent directly to store counter.`,
          duration: 5000,
          position: "top-right",
        }
      );

      // Broadcast order to merchant tabs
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
      toast.error(err.message || "Failed to place order. Please try again.");
    } finally {
      setIsSubmitting(null);
    }
  };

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
              className="text-xs font-semibold text-rose-600 hover:text-rose-700 flex items-center gap-1 transition-colors cursor-pointer"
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
                <strong>{formatINR(minOrder - subtotalPaise)}</strong> more to proceed.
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
              const isUnavailable = it.availability === "out_of_stock" || Boolean(it.unavailableReason);
              const key = cartLineKey(it);
              return (
                <div
                  key={key}
                  className={`p-4 sm:p-6 flex flex-col sm:flex-row sm:items-start justify-between gap-5 transition-colors ${
                    isUnavailable ? "bg-rose-50/40" : "hover:bg-slate-50/40"
                  }`}
                >
                  <div className="flex items-start gap-4 min-w-0">
                    {/* Item Thumbnail: Clickable to view all product details */}
                    <Link
                      href={`/p/${it.productId}`}
                      className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl overflow-hidden bg-white shrink-0 border border-slate-200 p-1 flex items-center justify-center hover:border-teal-600 transition-colors cursor-pointer group"
                      title="Click to view product details"
                    >
                      <ImageWithFallback
                        src={it.imageUrl}
                        alt={it.name}
                        className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                      />
                    </Link>

                    <div className="min-w-0 space-y-1">
                      {it.brand && (
                        <span className="text-[11px] font-bold uppercase tracking-wider text-teal-700 block">
                          {it.brand}
                        </span>
                      )}
                      {/* Item Name: Clickable to view all product details */}
                      <Link
                        href={`/p/${it.productId}`}
                        className="block group"
                        title="Click to view product details"
                      >
                        <h4 className="text-sm sm:text-base font-bold text-slate-900 leading-snug group-hover:text-teal-700 transition-colors cursor-pointer">
                          {it.name}
                        </h4>
                      </Link>
                      <p className="text-xs text-slate-500">
                        {it.packLabel ? `${it.packLabel} pack · ` : ""}Seller: {cart.storeName}
                      </p>
                      <div className="flex items-baseline gap-2 pt-1">
                        <span className="text-base font-black text-slate-900">
                          {formatINR(it.pricePaise)}
                        </span>
                        <span className="text-xs text-slate-400">each</span>
                      </div>
                      {isUnavailable && (
                        <span className="inline-block text-xs font-bold text-rose-600">
                          {it.unavailableReason || "Currently out of stock"}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:flex-col sm:items-end gap-3 pt-3 sm:pt-0 border-t sm:border-t-0 border-slate-100 shrink-0">
                    <div className="text-right">
                      <span className="text-[11px] text-slate-400 block">Subtotal</span>
                      <span className="text-base font-black text-slate-900">
                        {formatINR(it.pricePaise * it.qty)}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <QtyStepper
                        qty={it.qty}
                        onChange={(q) => updateQty(key, q)}
                        size="md"
                      />
                      <button
                        type="button"
                        onClick={() => removeFromCart(key)}
                        className="text-xs font-bold text-rose-600 hover:text-rose-800 transition-colors uppercase tracking-wider cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Order Summary & In-Cart Direct Checkout */}
        <div className="w-full lg:w-96 shrink-0 space-y-4 sticky top-20">
          {/* Price Details Card */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 pb-3 border-b border-slate-100">
              Price Details
            </h3>

            <div className="space-y-3 text-sm text-slate-600">
              <div className="flex justify-between">
                <span>Price ({itemCount} {itemCount === 1 ? "item" : "items"})</span>
                <span className="font-semibold text-slate-900">
                  {formatINR(subtotalPaise)}
                </span>
              </div>

              <div className="flex justify-between">
                <span>Delivery Charges</span>
                <span className="font-semibold text-emerald-600">
                  {fulfillmentMode === "delivery" && deliveryFee > 0
                    ? formatINR(deliveryFee)
                    : "FREE (Store Pickup)"}
                </span>
              </div>

              <div className="pt-3 border-t border-slate-200 flex justify-between text-lg font-black text-slate-900">
                <span>Total Amount</span>
                <span className="text-teal-700">{formatINR(totalPaise)}</span>
              </div>
            </div>
          </div>

          {/* Fulfillment & Checkout Card */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 pb-2 border-b border-slate-100">
              Checkout & Payment
            </h3>

            {/* Fulfillment Mode Toggle */}
            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-700">Fulfillment Mode</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setFulfillmentMode("pickup")}
                  className={`p-2.5 rounded-xl border text-xs font-bold flex flex-col items-center gap-1 transition-all cursor-pointer ${
                    fulfillmentMode === "pickup"
                      ? "border-teal-600 bg-teal-50/70 text-teal-900 shadow-2xs"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <Store className="w-4 h-4 text-teal-700" />
                  <span>Store Pickup</span>
                  <span className="text-[10px] text-teal-700 font-semibold">Free counter pickup</span>
                </button>

                <button
                  type="button"
                  onClick={() => setFulfillmentMode("delivery")}
                  disabled={!deliveryOffered}
                  className={`p-2.5 rounded-xl border text-xs font-bold flex flex-col items-center gap-1 transition-all cursor-pointer ${
                    !deliveryOffered
                      ? "opacity-50 cursor-not-allowed bg-slate-50 border-slate-200 text-slate-400"
                      : fulfillmentMode === "delivery"
                      ? "border-teal-600 bg-teal-50/70 text-teal-900 shadow-2xs"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <Bike className="w-4 h-4 text-teal-700" />
                  <span>Home Delivery</span>
                  <span className="text-[10px] text-slate-400">
                    {deliveryOffered ? "To your address" : "Not offered by store"}
                  </span>
                </button>
              </div>
            </div>

            {/* Delivery address input if delivery is chosen */}
            {fulfillmentMode === "delivery" && (
              <div className="space-y-2 pt-2 border-t border-slate-100 animate-in fade-in duration-200">
                <label className="block space-y-1">
                  <span className="text-xs font-bold text-slate-700">Delivery Address</span>
                  <input
                    type="text"
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="House, Street, Area..."
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-bold text-slate-700">Pincode</span>
                  <input
                    type="text"
                    value={deliveryPincode}
                    onChange={(e) => setDeliveryPincode(e.target.value)}
                    placeholder="302001"
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </label>
              </div>
            )}

            {/* Contact Phone */}
            <div className="space-y-1.5 pt-1">
              <span className="text-xs font-bold text-slate-700">Contact Number</span>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="98765 43210"
                  className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-300 text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                />
              </div>
            </div>

            {/* 2 Checkout Buttons: Pay at Store Counter vs Pay Online Now */}
            <div className="pt-2 space-y-2.5">
              {/* Button 1: Pay at Store Counter */}
              <button
                type="button"
                onClick={() => handlePlaceOrder("cash")}
                disabled={isBelowMin || hasUnavailableItems || isSubmitting !== null}
                className="w-full py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 !text-white font-bold text-xs sm:text-sm transition-all shadow-sm flex items-center justify-between cursor-pointer active:scale-98"
              >
                <div className="flex items-center gap-2">
                  {isSubmitting === "cash" ? (
                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                  ) : (
                    <Banknote className="w-4 h-4 text-emerald-400" />
                  )}
                  <span className="!text-white">
                    {fulfillmentMode === "delivery" ? "Cash on Delivery (COD)" : "Pay at Store Counter"}
                  </span>
                </div>
                <span className="font-extrabold text-emerald-400">{formatINR(totalPaise)}</span>
              </button>

              {/* Button 2: Pay Online Now */}
              <button
                type="button"
                onClick={() => handlePlaceOrder("online")}
                disabled={isBelowMin || hasUnavailableItems || isSubmitting !== null}
                className="w-full py-3 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-40 !text-white font-bold text-xs sm:text-sm transition-all shadow-md flex items-center justify-between cursor-pointer active:scale-98"
              >
                <div className="flex items-center gap-2">
                  {isSubmitting === "online" ? (
                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                  ) : (
                    <CreditCard className="w-4 h-4 text-amber-300" />
                  )}
                  <span>Pay Online Now</span>
                </div>
                <span className="font-extrabold text-amber-300">{formatINR(totalPaise)}</span>
              </button>
            </div>

            <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400 pt-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Direct checkout · No extra fees · Instant store notification</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
