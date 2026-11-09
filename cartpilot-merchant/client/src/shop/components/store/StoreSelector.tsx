import React, { useState, useEffect } from "react";
import { Store, ChevronDown, Check, Search, X, Bike, ShoppingBag } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useStoreSelection } from "../../hooks/useStoreSelection";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";
import { getNearbyStores } from "../../api/market";
import { formatDistance } from "../../lib/format";
import type { StoreProfile } from "../../api/types";

interface StoreSelectorProps {
  className?: string;
  onSelect?: (store: StoreProfile | null) => void;
}

/**
 * "Shop from" store dropdown with search button. Choosing a store limits home,
 * categories, search, and assistant to that store; "All stores" compares all nearby stores.
 */
export function StoreSelector({ className = "", onSelect }: StoreSelectorProps) {
  const { selectedStore, selectStore, clearStore } = useStoreSelection();
  const { location, isDefaultLocation } = useCustomerLocation();
  const [open, setOpen] = useState(false);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    // If user hasn't chosen a real location, omit lat/lng to get all live stores without distance cutoff
    const params = isDefaultLocation ? {} : { lat: location.lat, lng: location.lng };
    getNearbyStores(params)
      .then((res) => setStores(res.stores || []))
      .catch(() => setStores([]))
      .finally(() => setLoading(false));
  }, [open, isDefaultLocation, location.lat, location.lng]);

  const q = appliedQuery.trim().toLowerCase();
  const filteredStores = stores.filter(
    (s) => !q || s.name.toLowerCase().includes(q) || (s.address || "").toLowerCase().includes(q)
  );

  const choose = (store: StoreProfile | null) => {
    if (store) selectStore({ slug: store.slug, name: store.name });
    else clearStore();
    onSelect?.(store);
    setOpen(false);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedQuery(search.trim());
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`h-8 pl-2.5 pr-2 rounded-full border text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors max-w-[220px] cursor-pointer ${
            selectedStore
              ? "border-teal-700 bg-teal-700 text-white hover:bg-teal-800"
              : "border-slate-300 bg-white text-slate-800 hover:border-slate-400"
          } ${className}`}
          aria-label={selectedStore ? `Shopping from ${selectedStore.name}. Change store` : "Choose a store to shop from"}
        >
          <Store className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{selectedStore ? selectedStore.name : "All stores"}</span>
          <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-80 sm:w-96 p-0 bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden z-50 text-slate-900"
      >
        {/* Header & Search Form with explicit Search Button */}
        <div className="p-3 bg-slate-50/80 border-b border-slate-100 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Shop from</span>
            {selectedStore && (
              <button
                type="button"
                onClick={() => choose(null)}
                className="text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
              >
                Reset to all stores
              </button>
            )}
          </div>

          <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setAppliedQuery(e.target.value);
                }}
                placeholder="Search stores by name or area..."
                className="w-full h-8.5 pl-8 pr-7 bg-white border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setAppliedQuery("");
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear store search"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="h-8.5 px-3 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer shadow-xs"
            >
              <Search className="w-3 h-3" />
              <span>Search</span>
            </button>
          </form>
        </div>

        {/* All stores option */}
        <div className="p-2 pb-1">
          <button
            type="button"
            onClick={() => choose(null)}
            className={`w-full px-3 py-2 rounded-xl border flex items-center justify-between text-left transition-colors cursor-pointer ${
              !selectedStore ? "border-teal-700 bg-teal-50" : "border-slate-200/80 hover:bg-slate-50"
            }`}
          >
            <div>
              <div className="text-xs font-bold text-slate-900">All stores near you</div>
              <div className="text-[11px] text-slate-500">Compare prices and stock across all stores</div>
            </div>
            {!selectedStore && <Check className="w-4 h-4 text-teal-700 shrink-0" />}
          </button>
        </div>

        {/* Stores list */}
        <div className="max-h-64 overflow-y-auto px-2 pb-2 space-y-1">
          {loading ? (
            Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-11 rounded-xl bg-slate-100 animate-pulse" />
            ))
          ) : filteredStores.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              {stores.length === 0
                ? "No stores are active yet."
                : `No stores found matching "${appliedQuery || search}".`}
            </p>
          ) : (
            filteredStores.map((store) => {
              const isSelected = selectedStore?.slug === store.slug;
              const delivers = store.delivery_fee_paise != null;
              return (
                <button
                  key={store.id}
                  type="button"
                  onClick={() => choose(store)}
                  className={`w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                    isSelected ? "bg-teal-50 ring-1 ring-teal-700" : "hover:bg-slate-50"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${store.is_open ? "bg-emerald-500" : "bg-slate-300"}`}
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold text-slate-900 truncate">{store.name}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {store.is_open ? "Open now" : "Closed now"}
                      {!isDefaultLocation && store.distance_km != null && ` · ${formatDistance(store.distance_km)}`}
                      {store.address ? ` · ${store.address}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 text-slate-400 shrink-0" aria-hidden>
                    {delivers && <span title="Delivers"><Bike className="w-3.5 h-3.5" /></span>}
                    {(store.fulfillment_modes || []).includes("pickup") && (
                      <span title="Pickup"><ShoppingBag className="w-3.5 h-3.5" /></span>
                    )}
                  </div>
                  {isSelected && <Check className="w-4 h-4 text-teal-700 shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
