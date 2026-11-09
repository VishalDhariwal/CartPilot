import React from "react";
import { Link } from "wouter";
import { Store, MapPin, Plus } from "lucide-react";
import type { ListingOffer } from "../../api/types";
import { useCart } from "@/contexts/CartContext";
import { PriceTag } from "./PriceTag";
import { AvailabilityBadge } from "./AvailabilityBadge";
import { QtyStepper } from "../common/QtyStepper";
import { formatDistance } from "../../lib/format";
import { isLoose, perUnitLabel } from "../../lib/loose";
import { PackAddControl } from "./PackAddControl";

interface OfferListProps {
  offers: ListingOffer[];
  product: {
    id: string;
    name: string;
    brand?: string;
    imageUrl?: string;
  };
  className?: string;
}

export function OfferList({ offers, product, className = "" }: OfferListProps) {
  const { cart, addToCart, updateQty } = useCart();

  if (!offers || offers.length === 0) {
    return (
      <div className="p-4 bg-slate-50 rounded-xl text-center text-sm text-slate-500">
        No other stores currently carry this item.
      </div>
    );
  }

  return (
    <div className={`overflow-hidden border border-slate-200/90 rounded-xl bg-white shadow-sm ${className}`}>
      <div className="bg-slate-50/80 px-4 py-3 border-b border-slate-200 flex justify-between items-center">
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
          All Sellers ({offers.length})
        </h4>
        <span className="text-xs text-slate-500">Sorted by stock & distance</span>
      </div>

      <div className="divide-y divide-slate-100">
        {offers.map((offer) => {
          const isItemInCartFromThisStore =
            cart?.storeSlug === offer.store_slug &&
            cart.items.some((it) => it.productId === product.id);

          const cartItem = isItemInCartFromThisStore
            ? cart?.items.find((it) => it.productId === product.id)
            : null;
          const qtyInCart = cartItem?.qty || 0;
          const isOutOfStock = offer.availability === "out_of_stock";

          const handleAdd = () => {
            const storeMeta = {
              slug: offer.store_slug,
              name: offer.store_name,
              id: offer.store_id,
            };
            const isLooseItem = (product as any).unit && ["g", "kg", "ml", "l"].includes(String((product as any).unit).toLowerCase());
            const itemMeta = {
              productId: product.id,
              name: product.name,
              brand: product.brand,
              pricePaise: offer.price_paise,
              availability: offer.availability,
              imageUrl: product.imageUrl,
              packQty: isLooseItem ? ((product as any).priceUnitQty || 1000) : undefined,
              packLabel: isLooseItem ? (["g", "kg"].includes(String((product as any).unit).toLowerCase()) ? "1 kg" : "1 L") : undefined,
              unit: (product as any).unit,
              ratePaise: isLooseItem ? offer.price_paise : undefined,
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
            <div
              key={offer.store_id || offer.store_slug}
              className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/60 transition-colors"
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800 shrink-0 mt-0.5">
                  <Store className="w-5 h-5" />
                </div>
                <div>
                  <Link
                    href={`/s/${offer.store_slug}`}
                    className="font-semibold text-slate-900 text-sm hover:text-teal-700 transition-colors inline-flex items-center gap-1.5"
                  >
                    <span>{offer.store_name}</span>
                  </Link>

                  <div className="flex items-center gap-2 mt-1">
                    {offer.distance_km !== null && offer.distance_km !== undefined && (
                      <span className="text-xs text-slate-500 inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-slate-400" />
                        <span>{formatDistance(offer.distance_km)}</span>
                      </span>
                    )}
                    <AvailabilityBadge availability={offer.availability} size="sm" />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-4 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                <div className="flex items-baseline gap-1">
                  <PriceTag pricePaise={offer.price_paise} mrpPaise={offer.mrp_paise} size="md" />
                  {isLoose(offer.unit) && <span className="text-xs text-slate-500">{perUnitLabel(offer.unit)}</span>}
                </div>

                <div className="shrink-0">
                  {isLoose(offer.unit) ? (
                    <PackAddControl
                      product={product}
                      store={{ slug: offer.store_slug, name: offer.store_name, id: offer.store_id }}
                      availability={offer.availability}
                      ratePaise={offer.price_paise}
                      unit={offer.unit}
                      priceUnitQty={offer.price_unit_qty || 1000}
                      packOptions={offer.pack_options}
                    />
                  ) : isOutOfStock ? (
                    <span className="text-xs font-medium text-slate-400 px-3 py-1 bg-slate-100 rounded-md">
                      Out of stock
                    </span>
                  ) : qtyInCart > 0 ? (
                    <QtyStepper
                      qty={qtyInCart}
                      onChange={(q) => updateQty(product.id, q)}
                      size="sm"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={handleAdd}
                      className="h-8 px-3.5 rounded-lg text-xs font-bold text-teal-800 bg-teal-50 border border-teal-600/30 hover:bg-teal-700 hover:text-white transition-all shadow-sm flex items-center gap-1 active:scale-95"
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
