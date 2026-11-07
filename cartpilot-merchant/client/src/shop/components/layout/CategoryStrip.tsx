import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { getCategories } from "../../api/market";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";
import { useStoreSelection } from "../../hooks/useStoreSelection";
import { StoreSelector } from "../store/StoreSelector";
import type { CategoryItem } from "../../api/types";

/**
 * Second header row: "Shop from" store filter, then browsable categories.
 * Scrolls horizontally on small screens; the store filter always stays visible on the left.
 */
export function CategoryStrip() {
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [location] = useLocation();
  const { location: custLoc, isDefaultLocation } = useCustomerLocation();
  const { selectedStore } = useStoreSelection();
  const storeSlug = selectedStore?.slug;

  useEffect(() => {
    let alive = true;
    getCategories({
      ...(isDefaultLocation ? {} : { lat: custLoc.lat, lng: custLoc.lng }),
      store: storeSlug,
    })
      .then((res) => alive && setCategories(res.categories || []))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isDefaultLocation, custLoc.lat, custLoc.lng, storeSlug]);

  const onAllItems = location === "/search" && !window.location.search.includes("category=");

  const chip = (active: boolean) =>
    `shrink-0 h-8 px-3.5 rounded-full text-[13px] inline-flex items-center transition-all ${
      active
        ? "bg-teal-700 !text-white font-bold shadow-xs ring-1 ring-teal-800/20"
        : "text-slate-700 hover:bg-slate-100 hover:text-slate-900 font-medium"
    }`;

  return (
    <div className="bg-white border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center gap-3 h-12">
        <div className="shrink-0 flex items-center gap-2">
          <span className="hidden sm:inline text-[13px] text-slate-500">Shop from</span>
          <StoreSelector />
        </div>

        <span className="w-px h-6 bg-slate-200 shrink-0" aria-hidden />

        <nav aria-label="Categories" className="min-w-0 flex-1 flex items-center gap-1 overflow-x-auto scrollbar-none">
          <Link href="/search" className={chip(onAllItems)}>
            All items
          </Link>
          {categories.slice(0, 16).map((c) => (
            <Link key={c.id} href={`/c/${c.id}`} className={chip(location === `/c/${c.id}`)}>
              {c.name}
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}
