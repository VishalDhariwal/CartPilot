import React, { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { MapPin, Bike, ShoppingBag, Sparkles, ChevronRight, X } from "lucide-react";
import { getCategories, getNearbyStores, searchCatalog } from "../api/market";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { useStoreSelection } from "../hooks/useStoreSelection";
import { useAuth } from "@/contexts/AuthContext";
import { LocationPicker } from "../components/store/LocationPicker";
import { ProductCard } from "../components/product/ProductCard";
import { ProductCardSkeleton } from "../components/common/Skeletons";
import { formatDistance, formatINR } from "../lib/format";
import type { CategoryItem, StoreProfile, ListingCard } from "../api/types";


export function HomePage() {
  const { isAuthenticated } = useAuth();
  const { location, isDefaultLocation } = useCustomerLocation();
  const { selectedStore, selectStore, clearStore } = useStoreSelection();
  const storeSlug = selectedStore?.slug;

  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [popular, setPopular] = useState<ListingCard[]>([]);
  const [rails, setRails] = useState<Array<{ category: CategoryItem; items: ListingCard[] }>>([]);
  const [otherStoreRecs, setOtherStoreRecs] = useState<ListingCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingOtherRecs, setLoadingOtherRecs] = useState(false);

  // Clear stale store products immediately when switching store
  useEffect(() => {
    setPopular([]);
    setRails([]);
  }, [storeSlug]);

  // Stores + categories depend on location and selected store filter
  useEffect(() => {
    let alive = true;
    const locParams = isDefaultLocation ? {} : { lat: location.lat, lng: location.lng, radius_km: 25 };
    Promise.all([
      getCategories({
        ...(isDefaultLocation ? {} : { lat: location.lat, lng: location.lng }),
        store: storeSlug,
      }),
      getNearbyStores(locParams),
    ])
      .then(([catRes, storeRes]) => {
        if (!alive) return;
        setCategories(catRes.categories || []);
        setStores(storeRes.stores || []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isDefaultLocation, location.lat, location.lng, storeSlug]);

  // Products depend on location, the store filter and the top categories
  const topCategories = useMemo(
    () => [...categories].sort((a, b) => b.product_count - a.product_count).slice(0, 3),
    [categories]
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    searchCatalog({ lat: location.lat, lng: location.lng, in_stock_only: true, store: storeSlug, page_size: 12, sort: "relevance" })
      .then((res) => alive && setPopular(res.items || []))
      .catch(() => alive && setPopular([]))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [location.lat, location.lng, storeSlug]);

  useEffect(() => {
    if (topCategories.length === 0) {
      setRails([]);
      return;
    }
    let alive = true;
    const base = { lat: location.lat, lng: location.lng, in_stock_only: true, store: storeSlug, page_size: 12, sort: "relevance" as const };
    Promise.all(topCategories.map((c) => searchCatalog({ ...base, category: c.id })))
      .then((results) => {
        if (!alive) return;
        setRails(
          topCategories
            .map((c, i) => ({ category: c, items: results[i]?.items || [] }))
            .filter((r) => r.items.length > 0)
        );
      })
      .catch(() => alive && setRails([]));
    return () => {
      alive = false;
    };
  }, [location.lat, location.lng, storeSlug, topCategories]);

  // When shopping at a specific store, fetch recommendations from other nearby stores
  useEffect(() => {
    if (!storeSlug) {
      setOtherStoreRecs([]);
      return;
    }
    let alive = true;
    setLoadingOtherRecs(true);
    searchCatalog({
      lat: location.lat,
      lng: location.lng,
      in_stock_only: true,
      page_size: 16,
      sort: "relevance",
    })
      .then((res) => {
        if (!alive) return;
        // Keep only items belonging to other stores
        const others = (res.items || []).filter((item) => item.store_slug !== storeSlug);
        setOtherStoreRecs(others);
      })
      .catch(() => alive && setOtherStoreRecs([]))
      .finally(() => alive && setLoadingOtherRecs(false));
    return () => {
      alive = false;
    };
  }, [location.lat, location.lng, storeSlug]);

  const openStores = stores.filter((s) => s.is_open);
  const activeStore = storeSlug ? stores.find((s) => s.slug === storeSlug) : undefined;
  const storeHasItems = popular.length > 0 || rails.length > 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-10 sm:space-y-12">
      {/* Hero: where am I shopping from? */}
      {selectedStore ? (
        <section className="rounded-2xl bg-teal-800 text-white p-6 sm:p-8 flex flex-col sm:flex-row sm:items-end gap-5 justify-between">
          <div className="space-y-2">
            <p className="text-sm text-teal-100">You're shopping at</p>
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight">{selectedStore.name}</h1>
            {activeStore && (
              <p className="text-sm text-teal-100 flex flex-wrap gap-x-4 gap-y-1">
                <span className="inline-flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${activeStore.is_open ? "bg-emerald-300" : "bg-slate-400"}`} />
                  {activeStore.is_open ? "Open now" : "Closed now"}
                </span>
                {activeStore.delivery_fee_paise != null && (
                  <span className="inline-flex items-center gap-1.5">
                    <Bike className="w-4 h-4" />
                    {activeStore.delivery_fee_paise === 0 ? "Free delivery" : `Delivery ${formatINR(activeStore.delivery_fee_paise)}`}
                  </span>
                )}
                {(activeStore.fulfillment_modes || []).includes("pickup") && (
                  <span className="inline-flex items-center gap-1.5">
                    <ShoppingBag className="w-4 h-4" /> Pickup
                  </span>
                )}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <Link
              href={`/s/${selectedStore.slug}`}
              className="h-10 px-4 rounded-lg bg-white text-teal-900 text-sm font-semibold inline-flex items-center hover:bg-teal-50 transition-colors"
            >
              Store details
            </Link>
            <button
              type="button"
              onClick={clearStore}
              className="h-10 px-4 rounded-lg border border-white/40 text-white text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-white/10 transition-colors"
            >
              <X className="w-4 h-4" /> All stores
            </button>
          </div>
        </section>
      ) : (
        <section className="grid lg:grid-cols-[1.15fr_1fr] gap-6 items-stretch">
          <div className="rounded-2xl bg-teal-800 text-white p-6 sm:p-9 flex flex-col justify-between gap-6">
            <div className="space-y-3">
              <h1 className="font-display text-3xl sm:text-[44px] leading-[1.05] font-extrabold tracking-tight max-w-lg">
                Everyday shopping from the stores around you
              </h1>
              <p className="text-teal-100 text-[15px] max-w-md">
                {isDefaultLocation
                  ? "Set your location to see which stores near you are open, and what's on their shelves right now."
                  : `${openStores.length} of ${stores.length} store${stores.length === 1 ? "" : "s"} near ${
                      location.area || location.address
                    } ${openStores.length === 1 ? "is" : "are"} open now. Order for pickup or delivery.`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isDefaultLocation ? (
                <div className="bg-white rounded-lg">
                  <LocationPicker />
                </div>
              ) : (
                <Link
                  href="/search"
                  className="h-11 px-5 rounded-lg bg-amber-400 text-slate-950 text-sm font-bold inline-flex items-center hover:bg-amber-300 transition-colors"
                >
                  Browse everything in stock
                </Link>
              )}
              {isAuthenticated && (
                <Link
                  href="/assistant"
                  className="h-11 px-4 rounded-lg border border-white/40 text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-white/10 transition-colors"
                >
                  <Sparkles className="w-4 h-4 text-amber-300" /> Plan a basket with the assistant
                </Link>
              )}
            </div>
          </div>

          {/* Nearest stores: the thing that makes this marketplace local */}
          <div className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 flex flex-col">
            <div className="flex items-baseline justify-between mb-3">
              <h2 className="font-display text-lg font-extrabold text-slate-900">Stores near you</h2>
              <span className="text-xs text-slate-500">Pick one to shop its shelf</span>
            </div>
            {stores.length === 0 ? (
              <p className="text-sm text-slate-500 py-6">
                No stores are live near this location yet. Try another area.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 -mx-2">
                {stores.slice(0, 5).map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => selectStore({ slug: s.slug, name: s.name })}
                      className="w-full flex items-center gap-3 px-2 py-3 rounded-lg text-left hover:bg-slate-50 transition-colors group"
                    >
                      <span className="w-10 h-10 rounded-lg bg-slate-100 text-slate-700 grid place-items-center font-display font-extrabold shrink-0">
                        {s.name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-slate-900 truncate">{s.name}</span>
                        <span className="block text-xs text-slate-500 truncate">
                          <span className={s.is_open ? "text-emerald-700" : "text-slate-500"}>
                            {s.is_open ? "Open now" : "Closed"}
                          </span>
                          {!isDefaultLocation && s.distance_km != null && `, ${formatDistance(s.distance_km)}`}
                          {s.delivery_fee_paise != null &&
                            (s.delivery_fee_paise === 0 ? ", free delivery" : `, delivery ${formatINR(s.delivery_fee_paise)}`)}
                        </span>
                      </span>
                      <span className="text-xs font-semibold text-teal-700 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity shrink-0">
                        Shop here
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}


      {selectedStore && !loading && !storeHasItems ? (
        <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 sm:p-10 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-full bg-slate-100 text-slate-500 flex items-center justify-center">
            <ShoppingBag className="w-7 h-7 text-slate-400" />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-display text-xl font-extrabold text-slate-900">
              No items in stock at {selectedStore.name}
            </h2>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              {selectedStore.name} hasn't listed items that are in stock right now. Check out recommendations from other nearby stores below or switch to all stores.
            </p>
          </div>
          <div className="flex justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={clearStore}
              className="h-10 px-4 rounded-lg bg-teal-700 text-white text-sm font-semibold hover:bg-teal-800 transition-colors inline-flex items-center gap-2"
            >
              <X className="w-4 h-4" /> Browse all stores
            </button>
          </div>
        </section>
      ) : (
        <>
          <ProductRail
            title={selectedStore ? `In stock at ${selectedStore.name}` : "In stock near you"}
            href="/search"
            items={popular}
            loading={loading}
          />

          {rails.map((r) => (
            <ProductRail key={r.category.id} title={r.category.name} href={`/c/${r.category.id}`} items={r.items} loading={false} />
          ))}

          {!loading && !selectedStore && popular.length === 0 && (
            <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center space-y-3">
              <h2 className="font-display text-lg font-extrabold text-slate-900">Nothing in stock here yet</h2>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                No store near this location has listed in-stock items. Try a different area.
              </p>
            </section>
          )}
        </>
      )}

      {/* Recommendations from other stores when shopping at a specific store */}
      {selectedStore && otherStoreRecs.length > 0 && (
        <div className="pt-2">
          <ProductRail
            title="Recommended from other nearby stores"
            subtitle="Available from other neighborhood stores near you"
            icon={<Sparkles className="w-5 h-5 text-amber-500" />}
            href="/search"
            items={otherStoreRecs}
            loading={loadingOtherRecs}
          />
        </div>
      )}
    </div>
  );
}

function ProductRail({
  title,
  subtitle,
  icon,
  href,
  items,
  loading,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  href: string;
  items: ListingCard[];
  loading: boolean;
}) {
  if (!loading && items.length === 0) return null;
  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            {icon}
            <h2 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900">{title}</h2>
          </div>
          {subtitle && <p className="text-xs sm:text-sm text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        <Link href={href} className="text-sm font-semibold text-teal-700 hover:text-teal-900 inline-flex items-center gap-0.5 shrink-0">
          See all <ChevronRight className="w-4 h-4" />
        </Link>
      </div>
      <div className="-mx-4 sm:mx-0 px-4 sm:px-0 flex gap-3 overflow-x-auto scrollbar-none snap-x snap-mandatory pb-1">
        {loading
          ? Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="w-[168px] sm:w-[208px] h-[340px] sm:h-[356px] shrink-0">
                <ProductCardSkeleton />
              </div>
            ))
          : items.map((p) => (
              <div key={`${p.product_id}-${p.store_slug}`} className="w-[168px] sm:w-[208px] h-[340px] sm:h-[356px] shrink-0 snap-start">
                <ProductCard item={p} />
              </div>
            ))}
      </div>
    </section>
  );
}
