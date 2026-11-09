import React from "react";
import { Link } from "wouter";
import { Plus, Store, MapPin } from "lucide-react";
import type { ListingCard } from "../../api/types";
import { useCart } from "@/contexts/CartContext";
import { ImageWithFallback } from "../common/ImageWithFallback";
import { PriceTag } from "./PriceTag";
import { AvailabilityBadge } from "./AvailabilityBadge";
import { QtyStepper } from "../common/QtyStepper";
import { formatDistance } from "../../lib/format";
import { isLoose, perUnitLabel } from "../../lib/loose";
import { PackAddControl } from "./PackAddControl";

interface ProductCardProps {
  item: ListingCard;
  onConflict?: (conflict: {
    currentStore: string;
    newStore: string;
    store: any;
    item: any;
  }) => void;
  className?: string;
}

export function ProductCard({ item, onConflict, className = "" }: ProductCardProps) {
  const { cart, addToCart, updateQty } = useCart();

  // Find if this product is in active cart
  const cartItem = cart?.items.find((it) => it.productId === item.product_id);
  const qtyInCart = cartItem?.qty || 0;
  const isOutOfStock = item.availability === "out_of_stock";
  const loose = isLoose(item.unit);

  const resolvedSlug = item.store_slug || (item as any).best_store?.slug || (item as any).all_offers?.[0]?.store_slug;
  const resolvedName = item.store_name || (item as any).best_store?.name || (item as any).all_offers?.[0]?.store_name || "Store";
  const resolvedId = item.store_id || (item as any).best_store?.id || (item as any).all_offers?.[0]?.store_id;

  const handleAdd = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const storeMeta = {
      slug: resolvedSlug,
      name: resolvedName,
      id: resolvedId,
    };

    const itemMeta = {
      productId: item.product_id,
      name: item.product_name || item.name,
      brand: item.brand,
      pricePaise: item.price_paise,
      availability: item.availability,
      imageUrl: item.image_url,
      packQty: loose ? (item.price_unit_qty || 1000) : undefined,
      packLabel: loose ? (["g", "kg"].includes(String(item.unit).toLowerCase()) ? "1 kg" : "1 L") : undefined,
      unit: item.unit,
      ratePaise: loose ? item.price_paise : undefined,
    };

    const res = addToCart(storeMeta, itemMeta, 1);
    if (res.conflict) {
      if (onConflict) {
        onConflict({
          currentStore: res.currentStore || "current store",
          newStore: res.newStore || item.store_name,
          store: storeMeta,
          item: itemMeta,
        });
      } else {
        // Dispatch global event for StoreConflictDialog in layout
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
    }
  };

  const handleQtyChange = (newQty: number) => {
    updateQty(item.product_id, newQty);
  };

  return (
    <div
      className={`shop-product-card group relative flex flex-col justify-between bg-white rounded-xl border border-slate-200/90 overflow-hidden p-3 transition-all duration-200 hover:border-teal-500/50 w-full h-[340px] sm:h-[356px] select-none ${className}`}
    >
      <Link href={`/p/${item.product_id}`} className="block focus:outline-none">
        {/* Product Image */}
        <div className="relative aspect-square w-full rounded-lg overflow-hidden bg-slate-50 mb-2">
          <ImageWithFallback
            src={item.image_url}
            alt={item.product_name || item.name}
            className="w-full h-full object-cover shop-product-img transition-transform duration-300"
          />
          <div className="absolute top-2 left-2 z-10">
            <AvailabilityBadge availability={item.availability} size="sm" />
          </div>
        </div>

        {/* Brand & Name (Strict Fixed Height) */}
        <div className="h-[52px] mb-1 flex flex-col justify-start overflow-hidden">
          {item.brand ? (
            <p className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase truncate leading-none h-3.5 mb-1">
              {item.brand}
            </p>
          ) : (
            <span className="h-3.5 mb-1 block" aria-hidden />
          )}
          <h4
            className="text-xs sm:text-sm font-semibold text-slate-800 line-clamp-2 leading-snug h-[34px] group-hover:text-teal-700 transition-colors"
            title={item.product_name || item.name}
          >
            {item.product_name || item.name}
          </h4>
        </div>
      </Link>

      {/* Footer: Price, Store info, and Add button (Strict Fixed Height) */}
      <div className="mt-auto pt-2 border-t border-slate-100 flex flex-col justify-between h-[74px]">
        {/* Store & Distance */}
        <div className="flex items-center justify-between text-[11px] text-slate-500 h-4">
          <Link
            href={`/s/${resolvedSlug || ""}`}
            className="inline-flex items-center gap-1 hover:text-teal-700 truncate max-w-[110px] sm:max-w-[130px]"
            title={resolvedName}
          >
            <Store className="w-3 h-3 text-slate-400 shrink-0" />
            <span className="truncate">{resolvedName}</span>
          </Link>

          {item.distance_km !== undefined && item.distance_km !== null && (
            <span className="inline-flex items-center gap-0.5 text-slate-400 shrink-0">
              <MapPin className="w-2.5 h-2.5" />
              <span>{formatDistance(item.distance_km)}</span>
            </span>
          )}
        </div>

        {/* Price & Action Row */}
        <div className="flex items-center justify-between gap-1.5 h-8">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-1 truncate">
              <PriceTag pricePaise={item.price_paise} mrpPaise={item.mrp_paise} size="sm" />
              {loose && <span className="text-[11px] text-slate-500 shrink-0">{perUnitLabel(item.unit)}</span>}
            </div>
          </div>

          <div className="shrink-0">
            {loose ? (
              <PackAddControl
                product={{ id: item.product_id, name: item.product_name || item.name, brand: item.brand, imageUrl: item.image_url }}
                store={{ slug: resolvedSlug, name: resolvedName, id: resolvedId }}
                availability={item.availability}
                ratePaise={item.price_paise}
                unit={item.unit}
                priceUnitQty={item.price_unit_qty || 1000}
                packOptions={item.pack_options}
              />
            ) : isOutOfStock ? (
              <button
                type="button"
                disabled
                className="h-8 px-2.5 rounded-lg text-[11px] font-semibold bg-slate-100 text-slate-400 cursor-not-allowed select-none"
              >
                Unavailable
              </button>
            ) : qtyInCart > 0 ? (
              <QtyStepper
                qty={qtyInCart}
                onChange={handleQtyChange}
                size="sm"
              />
            ) : (
              <button
                type="button"
                onClick={handleAdd}
                className="h-8 px-3 rounded-lg text-xs font-bold text-teal-800 bg-teal-50 border border-teal-600/30 hover:bg-teal-700 hover:text-white transition-all shadow-sm flex items-center gap-1 active:scale-95"
                aria-label={`Add ${item.product_name || item.name} to cart`}
              >
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>ADD</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
