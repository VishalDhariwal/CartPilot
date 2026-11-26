import React, { useState } from "react";
import { Plus, Check, ShoppingBag, Store, MapPin } from "lucide-react";
import type { ListingCard } from "../api/types";
import { useCart } from "@/contexts/CartContext";
import { formatINR } from "../lib/format";
import { ImageWithFallback } from "../components/common/ImageWithFallback";
import { QtyStepper } from "../components/common/QtyStepper";
import { availablePacksFor, isLoose, packLabel, packPricePaise, perUnitLabel } from "../lib/loose";
import { PackAddControl } from "../components/product/PackAddControl";

interface ProductCarouselMessageProps {
  title?: string;
  items: ListingCard[];
}

export function ProductCarouselMessage({
  title = "Recommended Options",
  items,
}: ProductCarouselMessageProps) {
  const { cart, addToCart, updateQty } = useCart();
  const [addedAll, setAddedAll] = useState(false);

  if (!items || items.length === 0) return null;

  const handleAddSingle = (item: ListingCard) => {
    const resolvedSlug = item.store_slug || (item as any).best_store?.slug;
    const resolvedName = item.store_name || (item as any).best_store?.name || "Store";
    const resolvedId = item.store_id || (item as any).best_store?.id;

    const storeMeta = {
      slug: resolvedSlug,
      name: resolvedName,
      id: resolvedId,
    };

    const looseItem = isLoose(item.unit);
    const validPacks = looseItem ? availablePacksFor(item.pack_options, item.available_qty) : [];
    const chosenPack = looseItem ? validPacks[0] : undefined;
    if (looseItem && !chosenPack) return;

    const itemMeta = {
      productId: item.product_id,
      name: item.product_name || item.name,
      brand: item.brand,
      pricePaise: chosenPack
        ? packPricePaise(chosenPack, item.price_paise, item.price_unit_qty || 1000)
        : item.price_paise,
      availability: item.availability || "in_stock",
      imageUrl: item.image_url,
      packQty: chosenPack,
      packLabel: chosenPack ? packLabel(chosenPack, item.unit) : undefined,
      unit: item.unit,
      ratePaise: looseItem ? item.price_paise : undefined,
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

  const handleAddAll = () => {
    for (const item of items) {
      if (item.availability !== "out_of_stock") {
        handleAddSingle(item);
      }
    }
    setAddedAll(true);
    setTimeout(() => setAddedAll(false), 2500);
  };

  const availableCount = items.filter((it) => {
    if (it.availability === "out_of_stock") return false;
    if (isLoose(it.unit) && availablePacksFor(it.pack_options, it.available_qty).length === 0) return false;
    return true;
  }).length;

  return (
    <div className="bg-slate-50 border border-slate-200/90 rounded-2xl p-3 space-y-2.5 max-w-full overflow-hidden shadow-xs">
      {/* Header with Title and "Add All" option */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/60 pb-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-extrabold text-slate-800 tracking-tight truncate">{title}</span>
          <span className="text-[10px] text-slate-500 font-medium shrink-0">
            ({items.length} {items.length === 1 ? "item" : "items"})
          </span>
        </div>

        {availableCount > 1 && (
          <button
            type="button"
            onClick={handleAddAll}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all shadow-xs flex items-center gap-1 shrink-0 ${
              addedAll
                ? "bg-emerald-600 text-white"
                : "bg-teal-700 hover:bg-teal-800 text-white active:scale-95 cursor-pointer"
            }`}
          >
            {addedAll ? (
              <>
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Added All!</span>
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Add all to cart</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Horizontal Carousel of Products */}
      <div className="flex gap-2.5 overflow-x-auto pb-2 scrollbar-none snap-x">
        {items.map((item) => {
          const cartItem = cart?.items.find((it) => it.productId === item.product_id);
          const qtyInCart = cartItem?.qty || 0;
          const isOutOfStock = item.availability === "out_of_stock";
          const resolvedName = item.store_name || (item as any).best_store?.name || "Store";

          return (
            <div
              key={`${item.product_id}-${item.store_slug}`}
              className="w-40 sm:w-44 shrink-0 snap-start bg-white rounded-xl border border-slate-200/90 p-2.5 flex flex-col justify-between shadow-xs hover:border-teal-400/60 transition-all"
            >
              <div>
                {/* Thumbnail */}
                <div className="relative aspect-square w-full rounded-lg overflow-hidden bg-slate-50 mb-2 border border-slate-100">
                  <ImageWithFallback
                    src={item.image_url}
                    alt={item.product_name || item.name}
                    className="w-full h-full object-cover"
                  />
                  {isOutOfStock && (
                    <span className="absolute inset-0 bg-white/70 backdrop-blur-2xs flex items-center justify-center text-[10px] font-bold text-slate-500 uppercase">
                      Out of stock
                    </span>
                  )}
                </div>

                {/* Brand & Title */}
                <div className="min-h-[38px] mb-1">
                  {item.brand && (
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 truncate">
                      {item.brand}
                    </p>
                  )}
                  <h4
                    className="text-xs font-semibold text-slate-800 line-clamp-2 leading-snug"
                    title={item.product_name || item.name}
                  >
                    {item.product_name || item.name}
                  </h4>
                </div>

                {/* Store Label */}
                <p className="text-[10px] text-slate-400 flex items-center gap-1 truncate mb-2">
                  <Store className="w-2.5 h-2.5 shrink-0 text-slate-400" />
                  <span className="truncate">{resolvedName}</span>
                </p>
              </div>

              {/* Price & Add to Cart Action */}
              <div className="mt-auto pt-2 border-t border-slate-100 flex items-center justify-between gap-1.5">
                <div>
                  <span className="text-xs font-bold text-slate-900 block leading-none">
                    {formatINR(item.price_paise)}
                  </span>
                  {item.mrp_paise && item.mrp_paise > item.price_paise && (
                    <span className="text-[10px] text-slate-400 line-through">
                      {formatINR(item.mrp_paise)}
                    </span>
                  )}
                </div>

                <div>
                  {isLoose(item.unit) ? (
                    <PackAddControl
                      product={{
                        id: item.product_id,
                        name: item.product_name || item.name,
                        brand: item.brand,
                        imageUrl: item.image_url,
                      }}
                      store={{
                        slug: item.store_slug || (item as any).best_store?.slug || (item as any).store?.slug,
                        name: resolvedName,
                        id: item.store_id || (item as any).best_store?.id,
                      }}
                      availability={item.availability}
                      availableQty={item.available_qty}
                      ratePaise={item.price_paise}
                      unit={item.unit}
                      priceUnitQty={item.price_unit_qty || 1000}
                      packOptions={item.pack_options}
                      size="sm"
                    />
                  ) : isOutOfStock ? (
                    <span className="text-[10px] font-semibold text-slate-400 bg-slate-100 px-2 py-1 rounded">
                      Unavailable
                    </span>
                  ) : qtyInCart > 0 ? (
                    <QtyStepper
                      qty={qtyInCart}
                      onChange={(newQty) => updateQty(item.product_id, newQty)}
                      size="sm"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleAddSingle(item)}
                      className="h-7 px-2.5 rounded-lg text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white shadow-xs flex items-center gap-1 transition-all active:scale-95 cursor-pointer"
                      aria-label={`Add ${item.product_name || item.name} to cart`}
                    >
                      <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>ADD</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
