import React from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { getCategories } from "../../api/market";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";
import { useStoreSelection } from "../../hooks/useStoreSelection";
import { StoreSelector } from "../store/StoreSelector";

/**
 * Second header row: "Shop from" store filter, then browsable categories.
 * Shares the ["market-categories", ...] query key with HomePage so categories
 * are fetched only once per location/store combination.
 */
export function CategoryStrip() {
  const [location] = useLocation();
  const { location: custLoc, isDefaultLocation } = useCustomerLocation();
  const { selectedStore } = useStoreSelection();
  const storeSlug = selectedStore?.slug;

  const { data: catData } = useQuery({
    queryKey: [
      "market-categories",
      isDefaultLocation,
      isDefaultLocation ? null : custLoc.lat,
      isDefaultLocation ? null : custLoc.lng,
      storeSlug ?? null,
    ],
    queryFn: () =>
      getCategories({
        ...(isDefaultLocation ? {} : { lat: custLoc.lat, lng: custLoc.lng }),
        store: storeSlug,
      }),
  });
  const categories = catData?.categories || [];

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
        <div className="shrink-0 flex items-center">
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
