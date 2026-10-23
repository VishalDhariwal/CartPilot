import React, { useState, useEffect } from "react";
import { Store, ChevronDown, Check, Search, X, Bike, ShoppingBag } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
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
 * "Shop from" filter. Choosing a store limits home, categories, search and the assistant
 * to that store; "All stores" shows every nearby store's offers.
 */
export function StoreSelector({ className = "", onSelect }: StoreSelectorProps) {
  const { selectedStore, selectStore, clearStore } = useStoreSelection();
  const { location, isDefaultLocation } = useCustomerLocation();
  const [open, setOpen] = useState(false);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    getNearbyStores({ lat: location.lat, lng: location.lng })
      .then((res) => setStores(res.stores || []))
      .catch(() => setStores([]))
      .finally(() => setLoading(false));
  }, [open, location.lat, location.lng]);

  const q = search.trim().toLowerCase();
  const filteredStores = stores.filter(
    (s) => !q || s.name.toLowerCase().includes(q) || (s.address || "").toLowerCase().includes(q)
  );

  const choose = (store: StoreProfile | null) => {
    if (store) selectStore({ slug: store.slug, name: store.name });
    else clearStore();
    onSelect?.(store);
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className={`h-8 pl-2.5 pr-2 rounded-full border text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors max-w-[220px] ${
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
      </DialogTrigger>

      <DialogContent className="sm:max-w-md bg-white p-0 overflow-hidden rounded-2xl gap-0">
        <DialogHeader className="px-5 pt-5 pb-3 text-left">
          <DialogTitle className="font-display text-lg font-extrabold text-slate-900">Shop from</DialogTitle>
          <p className="text-sm text-slate-500">
            Pick one store to see only its shelf, or compare all stores near you.
          </p>
        </DialogHeader>

        <div className="px-5 pb-5 space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by store name or area"
              className="w-full h-10 pl-9 pr-9 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
                aria-label="Clear store search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => choose(null)}
            className={`w-full px-3 py-2.5 rounded-xl border flex items-center justify-between text-left transition-colors ${
              !selectedStore ? "border-teal-700 bg-teal-50" : "border-slate-200 hover:bg-slate-50"
            }`}
          >
            <div>
              <div className="text-sm font-semibold text-slate-900">All stores near you</div>
              <div className="text-xs text-slate-500">Compare prices and stock across stores</div>
            </div>
            {!selectedStore && <Check className="w-4 h-4 text-teal-700" />}
          </button>

          <div className="max-h-72 overflow-y-auto -mx-1 px-1 space-y-1">
            {loading ? (
              Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-14 rounded-xl bg-slate-100 animate-pulse" />
              ))
            ) : filteredStores.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500">
                {stores.length === 0 ? "No stores are delivering or open for pickup near this location yet." : "No store matches that search."}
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
                    className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-3 text-left transition-colors ${
                      isSelected ? "bg-teal-50 ring-1 ring-teal-700" : "hover:bg-slate-50"
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${store.is_open ? "bg-emerald-500" : "bg-slate-300"}`}
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-slate-900 truncate">{store.name}</div>
                      <div className="text-xs text-slate-500 truncate">
                        {store.is_open ? "Open now" : "Closed now"}
                        {!isDefaultLocation && store.distance_km != null && ` · ${formatDistance(store.distance_km)}`}
                        {store.address ? ` · ${store.address}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 text-slate-400 shrink-0" aria-hidden>
                      {delivers && <Bike className="w-3.5 h-3.5" />}
                      {(store.fulfillment_modes || []).includes("pickup") && <ShoppingBag className="w-3.5 h-3.5" />}
                    </div>
                    {isSelected && <Check className="w-4 h-4 text-teal-700 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
