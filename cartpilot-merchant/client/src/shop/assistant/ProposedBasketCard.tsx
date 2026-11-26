import React, { useState } from "react";
import { Link } from "wouter";
import { ShoppingBag, Store, Check, Plus, Trash2 } from "lucide-react";
import type { ListingCard } from "../api/types";
import { useCart } from "@/contexts/CartContext";
import { formatINR } from "../lib/format";
import { ImageWithFallback } from "../components/common/ImageWithFallback";
import { QtyStepper } from "../components/common/QtyStepper";
import { availablePacksFor, isLoose, packLabel, packPricePaise } from "../lib/loose";

interface BasketLine {
  product: ListingCard;
  qty: number;
}

interface ProposedBasketCardProps {
  storeSlug: string;
  storeName: string;
  lines: BasketLine[];
  subtotalPaise: number;
}

export function ProposedBasketCard({
  storeSlug,
  storeName,
  lines: initialLines,
  subtotalPaise: initialSubtotal,
}: ProposedBasketCardProps) {
  const { replaceItems } = useCart();
  const [lines, setLines] = useState<BasketLine[]>(initialLines);
  const [added, setAdded] = useState(false);

  // Loose goods: the basket uses the store's smallest available online pack (e.g. 500 g of dal)
  const lineUnit = (l: any) => {
    const pack = isLoose(l.product.unit)
      ? availablePacksFor(l.product.pack_options, l.product.available_qty)[0]
      : undefined;
    return {
      pack,
      price: pack ? packPricePaise(pack, l.product.price_paise, l.product.price_unit_qty || 1000) : l.product.price_paise,
    };
  };
  const currentSubtotal = lines.reduce((sum, l) => sum + lineUnit(l).price * l.qty, 0);

  const handleQtyChange = (productId: string, newQty: number) => {
    if (newQty <= 0) {
      setLines((prev) => prev.filter((l) => l.product.product_id !== productId));
    } else {
      setLines((prev) =>
        prev.map((l) =>
          l.product.product_id === productId ? { ...l, qty: newQty } : l
        )
      );
    }
  };

  const handleAddAllToCart = () => {
    if (lines.length === 0) return;

    const storeMeta = {
      slug: storeSlug,
      name: storeName,
    };

    const cartItems = lines
      .filter((l) => !isLoose(l.product.unit) || lineUnit(l).pack)
      .map((l) => {
        const { pack, price } = lineUnit(l);
        return {
          productId: l.product.product_id,
          name: l.product.product_name || l.product.name,
          brand: l.product.brand,
          pricePaise: price,
          qty: l.qty,
          availability: l.product.availability || "in_stock",
          imageUrl: l.product.image_url,
          ...(pack ? { packQty: pack, packLabel: packLabel(pack, l.product.unit), unit: l.product.unit, ratePaise: l.product.price_paise } : {}),
        };
      });

    const res = replaceItems(storeMeta, cartItems);

    if (res.conflict) {
      window.dispatchEvent(
        new CustomEvent("cartpilot-store-conflict", {
          detail: {
            currentStore: res.currentStore,
            newStore: res.newStore,
            store: storeMeta,
            items: cartItems,
          },
        })
      );
    } else {
      setAdded(true);
      setTimeout(() => setAdded(false), 2500);
    }
  };

  if (lines.length === 0) {
    return (
      <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-center text-xs text-slate-500">
        All basket items have been removed.
      </div>
    );
  }

  return (
    <div className="bg-white border-2 border-teal-600/30 rounded-2xl p-4 shadow-sm space-y-3.5">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800">
            <ShoppingBag className="w-3.5 h-3.5" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-slate-900">
              Proposed Shopping Basket
            </h4>
            <div className="flex items-center gap-1 text-[11px] text-slate-500">
              <Store className="w-3 h-3 text-slate-400" />
              <span>{storeName}</span>
            </div>
          </div>
        </div>

        <span className="text-[10px] font-bold uppercase tracking-wider text-teal-800 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-200">
          Single-Store
        </span>
      </div>

      {/* Lines */}
      <div className="space-y-2.5 max-h-60 overflow-y-auto divide-y divide-slate-100 pr-1">
        {lines.map((line) => (
          <div
            key={line.product.product_id}
            className="flex items-center justify-between gap-2.5 pt-2 first:pt-0"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-10 h-10 rounded-lg overflow-hidden bg-slate-100 shrink-0 border border-slate-200/80">
                <ImageWithFallback
                  src={line.product.image_url}
                  alt={line.product.product_name}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {line.product.product_name || line.product.name}
                </div>
                <div className="text-[11px] font-bold text-slate-700">
                  {formatINR(lineUnit(line).price)}{lineUnit(line).pack ? ` · ${packLabel(lineUnit(line).pack!, line.product.unit)}` : ""}
                </div>
              </div>
            </div>

            <div className="shrink-0">
              <QtyStepper
                qty={line.qty}
                onChange={(q) => handleQtyChange(line.product.product_id, q)}
                size="sm"
              />
            </div>
          </div>
        ))}
      </div>

      {/* Total & Action */}
      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-3">
        <div>
          <span className="text-[11px] text-slate-500 block">Subtotal</span>
          <span className="text-sm font-black text-slate-900">
            {formatINR(currentSubtotal)}
          </span>
        </div>

        <button
          type="button"
          onClick={handleAddAllToCart}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm active:scale-95 ${
            added
              ? "bg-emerald-600 text-white"
              : "bg-teal-700 hover:bg-teal-800 text-white"
          }`}
        >
          {added ? (
            <>
              <Check className="w-4 h-4 stroke-[2.5]" />
              <span>Added to Cart!</span>
            </>
          ) : (
            <>
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Add All to Cart</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
