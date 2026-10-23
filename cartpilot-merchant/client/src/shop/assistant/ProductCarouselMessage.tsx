import React from "react";
import type { ListingCard } from "../api/types";
import { ProductCard } from "../components/product/ProductCard";

interface ProductCarouselMessageProps {
  title?: string;
  items: ListingCard[];
}

export function ProductCarouselMessage({
  title = "Recommended Options",
  items,
}: ProductCarouselMessageProps) {
  if (!items || items.length === 0) return null;

  return (
    <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-3 space-y-2.5 max-w-full overflow-hidden">
      <div className="text-xs font-bold text-slate-800 tracking-tight flex items-center justify-between">
        <span>{title}</span>
        <span className="text-[10px] text-slate-400 font-normal">
          {items.length} {items.length === 1 ? "item" : "items"}
        </span>
      </div>

      <div className="flex gap-2.5 overflow-x-auto pb-2 scrollbar-none snap-x">
        {items.map((item) => (
          <div
            key={`${item.product_id}-${item.store_slug}`}
            className="w-44 sm:w-48 shrink-0 snap-start bg-white"
          >
            <ProductCard item={item} />
          </div>
        ))}
      </div>
    </div>
  );
}
