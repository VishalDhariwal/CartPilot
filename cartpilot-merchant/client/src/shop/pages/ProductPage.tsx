import React, { useState, useEffect } from "react";
import { useParams, Link } from "wouter";
import { Store, MapPin, Sparkles, ShieldCheck, Truck, ArrowLeft, Plus } from "lucide-react";
import { getProductDetails, getProductSubstitutes } from "../api/market";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { useCart } from "@/contexts/CartContext";
import { useAuth } from "@/contexts/AuthContext";
import type { ProductDetailsResponse, ListingCard, ListingOffer } from "../api/types";
import { PriceTag } from "../components/product/PriceTag";
import { AvailabilityBadge } from "../components/product/AvailabilityBadge";
import { QtyStepper } from "../components/common/QtyStepper";
import { OfferList } from "../components/product/OfferList";
import { SubstitutesRail } from "../components/product/SubstitutesRail";
import { ImageWithFallback } from "../components/common/ImageWithFallback";
import { formatDistance, formatINR } from "../lib/format";
import { isLoose, perUnitLabel } from "../lib/loose";
import { PackAddControl } from "../components/product/PackAddControl";

export function ProductPage() {
  const params = useParams<{ productId: string }>();
  const productId = params.productId;
  const { location: custLoc } = useCustomerLocation();
  const { cart, addToCart, updateQty } = useCart();
  const { isAuthenticated } = useAuth();

  const [details, setDetails] = useState<ProductDetailsResponse | null>(null);
  const [substitutes, setSubstitutes] = useState<ListingCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);

  useEffect(() => {
    if (!productId) return;
    setLoading(true);
    setError(null);

    getProductDetails(productId, { lat: custLoc.lat, lng: custLoc.lng })
      .then((data) => {
        setDetails(data);
        // If best offer exists, fetch substitutes if out of stock
        if (data.offers && data.offers.length > 0) {
          const best = data.offers[0];
          getProductSubstitutes(productId, best.store_slug)
            .then((res) => setSubstitutes(res.substitutes || []))
            .catch(() => {});
        }
      })
      .catch((err) => {
        setError(err.message || "Product not found or unavailable.");
      })
      .finally(() => setLoading(false));
  }, [productId, custLoc.lat, custLoc.lng]);

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-8 animate-pulse">
        <div className="h-4 w-28 bg-slate-200 rounded" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-12 bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs">
          <div className="aspect-square rounded-2xl bg-slate-100" />
          <div className="space-y-4">
            <div className="h-5 w-24 bg-slate-200 rounded-md" />
            <div className="h-8 w-3/4 bg-slate-200 rounded-lg" />
            <div className="h-28 bg-slate-100 rounded-2xl" />
            <div className="h-12 bg-slate-200 rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !details || !details.product) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <h2 className="text-xl font-bold text-slate-800">Product Not Found</h2>
        <p className="text-sm text-slate-500">
          This product may have been removed or is not available in any nearby stores.
        </p>
        <div className="flex justify-center gap-3 pt-2">
          <Link
            href="/search"
            className="px-4 py-2 rounded-xl bg-teal-700 text-white font-bold text-xs"
          >
            Browse Products
          </Link>
          {isAuthenticated && (
            <Link
              href="/assistant"
              className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-500" />
              <span>Ask Assistant</span>
            </Link>
          )}
        </div>
      </div>
    );
  }

  const prod = details.product;
  const offers = details.offers || [];
  const bestOffer: ListingOffer | undefined = offers[0];

  const images = prod.images && prod.images.length > 0 ? prod.images : [];
  const mainImage = images[selectedImageIndex] || "";

  // Check if item from best offer is already in cart
  const cartItem =
    bestOffer && cart?.storeSlug === bestOffer.store_slug
      ? cart.items.find((it) => it.productId === prod.id)
      : null;
  const qtyInCart = cartItem?.qty || 0;
  const isOutOfStock = !bestOffer || bestOffer.availability === "out_of_stock";

  const handleAddBestOffer = () => {
    if (!bestOffer || isLoose(bestOffer.unit || prod.unit) || isOutOfStock) return;

    const storeMeta = {
      slug: bestOffer.store_slug,
      name: bestOffer.store_name,
      id: bestOffer.store_id,
    };
    const itemMeta = {
      productId: prod.id,
      name: prod.name,
      brand: prod.brand,
      pricePaise: bestOffer.price_paise,
      availability: bestOffer.availability,
      imageUrl: mainImage,
      unit: prod.unit,
    };

    const res = addToCart(storeMeta, itemMeta, 1);
    if (res.conflict) {
      window.dispatchEvent(
        new CustomEvent("cartpilot-store-conflict", {
          detail: {
            currentStore: res.currentStore,
            newStore: res.newStore,
            store: storeMeta,
            item: itemMeta,
          },
        })
      );
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-8">
      {/* Back button */}
      <div>
        <Link
          href="/search"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Search</span>
        </Link>
      </div>

      {/* Main Product Info Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-12 bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs">
        {/* Left: Gallery */}
        <div className="space-y-4">
          <div className="aspect-square rounded-2xl overflow-hidden bg-slate-50 border border-slate-100 flex items-center justify-center p-4">
            <ImageWithFallback
              src={mainImage}
              alt={prod.name}
              className="w-full h-full object-contain"
            />
          </div>

          {images.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {images.map((img, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedImageIndex(idx)}
                  className={`w-16 h-16 rounded-xl border-2 overflow-hidden shrink-0 transition-all ${
                    idx === selectedImageIndex
                      ? "border-teal-600 ring-2 ring-teal-100"
                      : "border-slate-200 opacity-70 hover:opacity-100"
                  }`}
                >
                  <img src={img} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Details & Best Offer Box */}
        <div className="space-y-6 flex flex-col justify-between">
          <div className="space-y-3">
            {prod.brand && (
              <span className="text-xs font-bold uppercase tracking-wider text-teal-800 bg-teal-50 px-2.5 py-1 rounded-md">
                {prod.brand}
              </span>
            )}

            <h1 className="text-xl sm:text-2xl md:text-3xl font-black text-slate-900 tracking-tight leading-snug">
              {prod.name}
            </h1>

            {prod.pack_size && (
              <div className="text-xs font-semibold text-slate-500">
                Pack Size: <span className="text-slate-800">{prod.pack_size}</span>
              </div>
            )}
          </div>

          {/* Featured / Best Offer Box */}
          {bestOffer ? (
            <div className="p-5 rounded-2xl bg-slate-50/80 border border-slate-200/90 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs text-slate-500 block mb-1">
                    Best Available Offer
                  </span>
                  <PriceTag
                    pricePaise={bestOffer.price_paise}
                    mrpPaise={bestOffer.mrp_paise}
                    size="lg"
                  />
                </div>
                <AvailabilityBadge availability={bestOffer.availability} size="md" />
              </div>

              {/* Store Pill */}
              <div className="flex items-center justify-between text-xs text-slate-600 pt-2 border-t border-slate-200/60">
                <Link
                  href={`/s/${bestOffer.store_slug}`}
                  className="font-semibold text-slate-900 hover:text-teal-700 flex items-center gap-1.5"
                >
                  <Store className="w-4 h-4 text-teal-700 shrink-0" />
                  <span>{bestOffer.store_name}</span>
                </Link>

                {bestOffer.distance_km !== null && (
                  <span className="text-slate-500 inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    <span>{formatDistance(bestOffer.distance_km)}</span>
                  </span>
                )}
              </div>

              {/* Action Button */}
              <div className="pt-2">
                {bestOffer && isLoose(bestOffer.unit || prod.unit) ? (
                  <div className="flex flex-col gap-2 bg-white p-3 rounded-xl border border-teal-200">
                    <span className="text-xs text-slate-600">
                      Sold loose at {formatINR(bestOffer.price_paise)}
                      {perUnitLabel(bestOffer.unit || prod.unit)}. Pick a pack size; the shop weighs it out for you.
                    </span>
                    <PackAddControl
                      product={{ id: prod.id, name: prod.name, brand: prod.brand, imageUrl: mainImage }}
                      store={{ slug: bestOffer.store_slug, name: bestOffer.store_name, id: bestOffer.store_id }}
                      availability={bestOffer.availability}
                      availableQty={bestOffer.available_qty}
                      ratePaise={bestOffer.price_paise}
                      unit={bestOffer.unit || prod.unit}
                      priceUnitQty={bestOffer.price_unit_qty || 1000}
                      packOptions={bestOffer.pack_options}
                      size="md"
                    />
                  </div>
                ) : isOutOfStock ? (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center justify-between">
                    <span>Currently out of stock at this store.</span>
                    {isAuthenticated && (
                      <Link
                        href={`/assistant?q=substitute for ${encodeURIComponent(prod.name)}`}
                        className="font-bold underline text-teal-800 flex items-center gap-1"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                        <span>Find Alternative</span>
                      </Link>
                    )}
                  </div>
                ) : qtyInCart > 0 ? (
                  <div className="flex items-center justify-between bg-white p-3 rounded-xl border border-teal-200">
                    <span className="text-xs font-semibold text-teal-900">
                      In your cart ({qtyInCart})
                    </span>
                    <QtyStepper
                      qty={qtyInCart}
                      onChange={(q) => updateQty(prod.id, q)}
                      size="md"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleAddBestOffer}
                    className="w-full py-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-black text-sm transition-all shadow-md flex items-center justify-center gap-2 active:scale-98"
                  >
                    <Plus className="w-4 h-4 stroke-[3]" />
                    <span>ADD TO CART</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="p-4 bg-slate-100 rounded-xl text-center text-xs text-slate-500">
              No store offers currently available for this product.
            </div>
          )}

          {/* Delivery & Assurance Badges */}
          <div className="grid grid-cols-2 gap-3 pt-2 text-xs text-slate-600">
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <Truck className="w-4 h-4 text-teal-700 shrink-0" />
              <span>Direct local store fulfillment</span>
            </div>
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100">
              <ShieldCheck className="w-4 h-4 text-teal-700 shrink-0" />
              <span>Real-time DB stock guaranteed</span>
            </div>
          </div>
        </div>
      </div>

      {/* Other Stores Selling This (OfferList Table) */}
      {offers.length > 1 && (
        <section className="space-y-3">
          <OfferList
            offers={offers}
            product={{
              id: prod.id,
              name: prod.name,
              brand: prod.brand,
              imageUrl: mainImage,
            }}
          />
        </section>
      )}

      {/* Substitutes Rail if out of stock or alternatives available */}
      {substitutes.length > 0 && (
        <section className="pt-4 border-t border-slate-200">
          <SubstitutesRail
            substitutes={substitutes}
            storeSlug={bestOffer?.store_slug}
          />
        </section>
      )}
    </div>
  );
}
