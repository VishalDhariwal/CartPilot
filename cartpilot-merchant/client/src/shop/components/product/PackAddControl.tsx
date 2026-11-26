import React, { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { cartLineKey, useCart } from "@/contexts/CartContext";
import { QtyStepper } from "../common/QtyStepper";
import { formatINR } from "../../lib/format";
import { availablePacksFor, packLabel, packPricePaise } from "../../lib/loose";

interface PackAddControlProps {
  product: { id: string; name: string; brand?: string; imageUrl?: string };
  store: { slug: string; name: string; id?: string };
  availability: string;
  availableQty?: number | null;
  ratePaise: number;
  unit?: string;
  priceUnitQty?: number;
  packOptions: unknown;
  size?: "sm" | "md";
}

/** Pick a pack size (500 g / 1 kg / 5 kg) for a loose item, then add it like a normal product. */
export function PackAddControl({
  product,
  store,
  availability,
  availableQty,
  ratePaise,
  unit,
  priceUnitQty = 1000,
  packOptions,
  size = "sm",
}: PackAddControlProps) {
  const { cart, addToCart, updateQty } = useCart();
  const packs = availablePacksFor(packOptions, availableQty);
  const [pack, setPack] = useState<number>(packs[0] || 0);

  useEffect(() => {
    if (packs.length > 0 && !packs.includes(pack)) {
      setPack(packs[0]);
    } else if (packs.length === 0 && pack !== 0) {
      setPack(0);
    }
  }, [packs.join(","), pack]);

  if (availability === "out_of_stock") {
    return (
      <span className="h-8 px-2.5 rounded-lg text-[11px] font-medium bg-slate-100 text-slate-400 inline-flex items-center whitespace-nowrap">
        Out of stock
      </span>
    );
  }
  if (!packs.length) {
    return (
      <span className="h-8 px-2.5 rounded-lg text-[11px] font-medium bg-slate-100 text-slate-500 inline-flex items-center whitespace-nowrap" title="Available at store counter">
        Store counter
      </span>
    );
  }

  const price = packPricePaise(pack, ratePaise, priceUnitQty);
  const key = cartLineKey({ productId: product.id, packQty: pack });
  const line = cart?.storeSlug === store.slug ? cart.items.find((it) => cartLineKey(it) === key) : undefined;

  const handleAdd = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const itemMeta = {
      productId: product.id,
      name: product.name,
      brand: product.brand,
      pricePaise: price,
      availability,
      imageUrl: product.imageUrl,
      packQty: pack,
      packLabel: packLabel(pack, unit),
      unit,
      ratePaise,
    };
    const res = addToCart(store, itemMeta, 1);
    if (res.conflict) {
      window.dispatchEvent(
        new CustomEvent("cartpilot-store-conflict", {
          detail: { currentStore: res.currentStore, newStore: res.newStore, store, item: itemMeta },
        })
      );
    }
  };

  const h = size === "sm" ? "h-8" : "h-10";
  return (
    <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
      <select
        value={pack}
        onChange={(e) => setPack(Number(e.target.value))}
        className={`${h} rounded-lg border border-slate-200 bg-white px-1 text-xs font-semibold text-slate-700 max-w-[85px] truncate`}
        aria-label="Pack size"
      >
        {packs.map((p) => (
          <option key={p} value={p}>
            {packLabel(p, unit)}
          </option>
        ))}
      </select>
      {line ? (
        <QtyStepper qty={line.qty} onChange={(q) => updateQty(key, q)} size={size} />
      ) : (
        <button
          type="button"
          onClick={handleAdd}
          className={`${h} px-2.5 rounded-lg text-xs font-bold text-teal-800 bg-teal-50 border border-teal-600/30 hover:bg-teal-700 hover:text-white transition-all shadow-sm flex items-center gap-1 active:scale-95 shrink-0`}
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
          <span>ADD</span>
        </button>
      )}
    </div>
  );
}
