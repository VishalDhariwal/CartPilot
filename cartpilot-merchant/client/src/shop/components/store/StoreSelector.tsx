import React, { useState, useEffect } from "react";
import { Store, ChevronDown, Check, Search, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useStoreSelection } from "../../hooks/useStoreSelection";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";
import { getNearbyStores } from "../../api/market";
import type { StoreProfile } from "../../api/types";

interface StoreSelectorProps {
  className?: string;
  onSelect?: (store: StoreProfile | null) => void;
}

export function StoreSelector({ className = "", onSelect }: StoreSelectorProps) {
  const { selectedStore, selectStore, clearStore } = useStoreSelection();
  const { location } = useCustomerLocation();
  const [open, setOpen] = useState(false);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (open) {
      setLoading(true);
      getNearbyStores({ lat: location.lat, lng: location.lng })
        .then((res) => {
          setStores(res.stores || []);
          setLoading(false);
        })
        .catch(() => setLoading(false));
    }
  }, [open, location.lat, location.lng]);

  const filteredStores = stores.filter((s) =>
    s.name.toLowerCase().includes(search.toLowerCase()) ||
    s.address.toLowerCase().includes(search.toLowerCase())
  );

  const handleChoose = (store: StoreProfile | null) => {
    if (store) {
      selectStore({ slug: store.slug, name: store.name });
    } else {
      clearStore();
    }
    if (onSelect) onSelect(store);
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className={`h-9 px-3 rounded-lg border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shadow-sm max-w-[170px] truncate ${className}`}
          aria-label="Select store"
        >
          <Store className="w-3.5 h-3.5 text-teal-700 shrink-0" />
          <span className="truncate">
            {selectedStore ? selectedStore.name : "All stores"}
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0 ml-auto" />
        </button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-md bg-white p-0 overflow-hidden rounded-2xl">
        <DialogHeader className="p-4 pb-2 border-b border-slate-100">
          <DialogTitle className="text-base font-bold text-slate-900">
            Choose Shopping Store
          </DialogTitle>
          <p className="text-xs text-slate-500">
            Shop directly from a specific store or browse items across all stores near you.
          </p>
        </DialogHeader>

        <div className="p-4 space-y-3">
          {/* Search box */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search store name or area..."
              className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* All stores option */}
          <button
            type="button"
            onClick={() => handleChoose(null)}
            className={`w-full p-3 rounded-xl border flex items-center justify-between text-left transition-all ${
              !selectedStore
                ? "border-teal-600 bg-teal-50/60 text-teal-950 font-semibold"
                : "border-slate-200 hover:bg-slate-50 text-slate-800"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-teal-100/70 text-teal-800 flex items-center justify-center font-bold text-xs">
                ALL
              </div>
              <div>
                <div className="text-xs font-bold">All Stores Near You</div>
                <div className="text-[11px] text-slate-500 font-normal">
                  Compare prices & availability across all neighborhood grocers
                </div>
              </div>
            </div>
            {!selectedStore && <Check className="w-4 h-4 text-teal-700" />}
          </button>

          {/* List of stores */}
          <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1 divide-y divide-slate-100">
            {loading ? (
              <div className="p-6 text-center text-xs text-slate-400">Loading stores...</div>
            ) : filteredStores.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">No stores match your search.</div>
            ) : (
              filteredStores.map((store) => {
                const isSelected = selectedStore?.slug === store.slug;
                return (
                  <button
                    key={store.id}
                    type="button"
                    onClick={() => handleChoose(store)}
                    className={`w-full p-2.5 rounded-lg flex items-center justify-between text-left transition-colors pt-3 ${
                      isSelected
                        ? "bg-teal-50/70 text-teal-950 font-semibold"
                        : "hover:bg-slate-50 text-slate-800"
                    }`}
                  >
                    <div className="min-w-0 pr-2">
                      <div className="text-xs font-semibold text-slate-900 truncate">
                        {store.name}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate mt-0.5">
                        {store.address}
                      </div>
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
