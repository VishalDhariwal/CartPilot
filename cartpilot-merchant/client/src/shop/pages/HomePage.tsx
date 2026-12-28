import React, { useMemo } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  MapPin,
  Bike,
  ShoppingBag,
  Sparkles,
  ChevronRight,
  X,
  CupSoda,
  Cookie,
  Wheat,
  Milk,
  Flame,
  SprayCan,
  Package,
} from "lucide-react";
import { getCategories, getNearbyStores, searchCatalog } from "../api/market";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { useStoreSelection } from "../hooks/useStoreSelection";
import { useAuth } from "@/contexts/AuthContext";
import { LocationPicker } from "../components/store/LocationPicker";
import { ProductCard } from "../components/product/ProductCard";
import { ProductCardSkeleton } from "../components/common/Skeletons";
import { LazyViewport } from "../components/common/LazyViewport";
import { formatDistance, formatINR } from "../lib/format";
import type { CategoryItem, ListingCard } from "../api/types";


export function HomePage() {
  const { isAuthenticated } = useAuth();
  const { location, isDefaultLocation } = useCustomerLocation();
  const { selectedStore, selectStore, clearStore } = useStoreSelection();
  const storeSlug = selectedStore?.slug;

  const locParams = isDefaultLocation ? {} : { lat: location.lat, lng: location.lng, radius_km: 25 };

  // Shared query key with CategoryStrip -> deduplicated into one request & cached across routes
  const { data: catData, isLoading: loadingCategories } = useQuery({
    queryKey: [
      "market-categories",
      isDefaultLocation,
      isDefaultLocation ? null : location.lat,
      isDefaultLocation ? null : location.lng,
      storeSlug ?? null,
    ],
    queryFn: () =>
      getCategories({
        ...(isDefaultLocation ? {} : { lat: location.lat, lng: location.lng }),
        store: storeSlug,
      }),
  });

  const { data: storeData } = useQuery({
    queryKey: [
      "market-stores",
      isDefaultLocation,
      isDefaultLocation ? null : location.lat,
      isDefaultLocation ? null : location.lng,
    ],
    queryFn: () => getNearbyStores(locParams),
  });

  const categories = catData?.categories || [];
  const stores = storeData?.stores || [];

  const topCategories = useMemo(
    () => [...categories].sort((a, b) => b.product_count - a.product_count).slice(0, 3),
    [categories]
  );

  const quickCategories = useMemo(
    () => [...categories].sort((a, b) => b.product_count - a.product_count).slice(0, 4),
    [categories]
  );

  const { data: popularData, isLoading: loading } = useQuery({
    queryKey: ["market-popular", location.lat, location.lng, storeSlug ?? null],
    queryFn: () =>
      searchCatalog({
        lat: location.lat,
        lng: location.lng,
        in_stock_only: true,
        store: storeSlug,
        page_size: 12,
        sort: "relevance",
      }),
  });
  const popular = popularData?.items || [];

  // When shopping at a specific store, fetch recommendations from other nearby stores
  const { data: otherRecsData, isLoading: loadingOtherRecs } = useQuery({
    queryKey: ["market-other-recs", location.lat, location.lng, storeSlug],
    enabled: Boolean(storeSlug),
    queryFn: () =>
      searchCatalog({
        lat: location.lat,
        lng: location.lng,
        in_stock_only: true,
        page_size: 16,
        sort: "relevance",
      }),
  });
  const otherStoreRecs = useMemo(
    () => (storeSlug ? (otherRecsData?.items || []).filter((item) => item.store_slug !== storeSlug) : []),
    [otherRecsData, storeSlug]
  );

  const openStores = stores.filter((s) => s.is_open);
  const activeStore = storeSlug ? stores.find((s) => s.slug === storeSlug) : undefined;
  const storeHasItems = popular.length > 0 || topCategories.length > 0;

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
        <section className="grid lg:grid-cols-[1.5fr_0.85fr] gap-5 sm:gap-6 items-stretch">
          <div className="relative overflow-hidden rounded-2xl bg-[#125b56] text-white p-6 sm:p-8 lg:p-9 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="relative z-10 flex flex-col justify-between gap-5 sm:gap-6 max-w-md lg:max-w-[390px]">
              <div className="space-y-2.5 sm:space-y-3">
                <h1 className="font-display text-3xl sm:text-[38px] lg:text-[42px] leading-[1.06] font-extrabold tracking-tight">
                  Everyday shopping from the stores around you
                </h1>
                <p className="text-teal-100 text-[14.5px] sm:text-[15px] leading-relaxed">
                  {isDefaultLocation
                    ? "Set your location to see which stores near you are open, and what's on their shelves right now."
                    : `${openStores.length} of ${stores.length} store${stores.length === 1 ? "" : "s"} near ${
                        location.area || location.address
                      } ${openStores.length === 1 ? "is" : "are"} open now. Order for pickup or delivery.`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {isDefaultLocation ? (
                  <div className="bg-white rounded-xl shadow-[0_6px_16px_-4px_rgba(0,0,0,0.22)]">
                    <LocationPicker />
                  </div>
                ) : (
                  <Link
                    href="/search"
                    className="h-11 px-5 rounded-xl bg-amber-400 text-slate-950 text-sm font-bold inline-flex items-center hover:bg-amber-300 transition-colors shadow-[inset_0_1px_1px_rgba(255,255,255,0.55),0_6px_14px_-4px_rgba(0,0,0,0.25)]"
                  >
                    Browse everything in stock
                  </Link>
                )}
                {isAuthenticated && (
                  <Link
                    href="/assistant"
                    className="h-11 px-4 rounded-xl bg-white/12 border border-white/25 text-white text-sm font-semibold inline-flex items-center gap-2 hover:bg-white/20 transition-colors shadow-[inset_0_1px_1px_rgba(255,255,255,0.2)]"
                  >
                    <span className="w-6 h-6 rounded-lg bg-amber-300/95 text-slate-950 inline-flex items-center justify-center shadow-[inset_0_1px_2px_rgba(255,255,255,0.7)]">
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    Plan a basket
                  </Link>
                )}
              </div>
            </div>

            <div className="relative z-10 shrink-0 self-center sm:self-end -mb-3 sm:-mb-5 lg:-mb-6 sm:-mr-3 lg:-mr-4">
              <img
                src="/brand/hero-groceries-720.webp"
                srcSet="/brand/hero-groceries-420.webp 420w, /brand/hero-groceries-720.webp 720w"
                sizes="(max-width: 640px) 190px, (max-width: 1024px) 250px, 310px"
                width={720}
                height={700}
                loading="eager"
                fetchPriority="high"
                decoding="async"
                alt="Fresh everyday Indian groceries in a woven basket"
                className="w-[190px] sm:w-[240px] lg:w-[285px] xl:w-[310px] h-auto select-none pointer-events-none"
                style={{
                  WebkitMaskImage: "radial-gradient(ellipse 76% 74% at 50% 50%, black 66%, transparent 100%)",
                  maskImage: "radial-gradient(ellipse 76% 74% at 50% 50%, black 66%, transparent 100%)",
                }}
              />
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


      {/* Quick Category Bento Strip with soft Claymorphism icon bubbles (reuses cached categories) */}
      {loadingCategories ? (
        <section className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4" aria-hidden>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-[74px] rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ))}
        </section>
      ) : quickCategories.length > 0 ? (
        <section className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4" aria-label="Popular categories">
          {quickCategories.map((cat) => {
            const visual = getCategoryVisual(cat.name);
            const CatIcon = visual.icon;
            return (
              <Link
                key={cat.id}
                href={`/c/${cat.id}`}
                className="group bg-white border border-slate-200/90 hover:border-teal-500/50 rounded-2xl p-3.5 sm:p-4 flex items-center gap-3 transition-all shadow-2xs hover:shadow-xs"
              >
                <span
                  className={`w-11 h-11 rounded-2xl shrink-0 grid place-items-center border ${visual.bg} ${visual.border} ${visual.text} shadow-[inset_0_2px_4px_rgba(255,255,255,0.88),0_6px_14px_-4px_rgba(15,118,110,0.16)] transition-transform group-hover:-translate-y-0.5`}
                >
                  <CatIcon className="w-5 h-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-slate-900 truncate group-hover:text-teal-800 transition-colors">
                    {cat.name}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {cat.product_count} {cat.product_count === 1 ? "item" : "items"}
                  </span>
                </span>
              </Link>
            );
          })}
        </section>
      ) : null}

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
            priorityCount={4}
          />

          {topCategories.map((cat) => (
            <LazyViewport
              key={`${cat.id}-${storeSlug ?? "all"}`}
              rootMargin="200px"
              placeholder={<ProductRail title={cat.name} href={`/c/${cat.id}`} items={[]} loading />}
            >
              <LazyCategoryRail
                category={cat}
                lat={location.lat}
                lng={location.lng}
                storeSlug={storeSlug}
              />
            </LazyViewport>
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

function getCategoryVisual(name: string) {
  const n = name.toLowerCase();
  if (n.includes("beverage") || n.includes("drink") || n.includes("juice") || n.includes("tea") || n.includes("coffee")) {
    return { icon: CupSoda, bg: "bg-sky-50", border: "border-sky-200/70", text: "text-sky-700" };
  }
  if (n.includes("snack") || n.includes("biscuit") || n.includes("munch") || n.includes("bakery")) {
    return { icon: Cookie, bg: "bg-amber-50", border: "border-amber-200/70", text: "text-amber-700" };
  }
  if (n.includes("personal") || n.includes("care") || n.includes("beauty") || n.includes("clean") || n.includes("household")) {
    return { icon: SprayCan, bg: "bg-violet-50", border: "border-violet-200/70", text: "text-violet-700" };
  }
  if (n.includes("dairy") || n.includes("milk") || n.includes("bread") || n.includes("egg")) {
    return { icon: Milk, bg: "bg-emerald-50", border: "border-emerald-200/70", text: "text-emerald-700" };
  }
  if (n.includes("atta") || n.includes("flour") || n.includes("rice") || n.includes("dal") || n.includes("grain") || n.includes("grocery")) {
    return { icon: Wheat, bg: "bg-orange-50", border: "border-orange-200/70", text: "text-orange-700" };
  }
  if (n.includes("spice") || n.includes("masala") || n.includes("oil")) {
    return { icon: Flame, bg: "bg-rose-50", border: "border-rose-200/70", text: "text-rose-700" };
  }
  return { icon: Package, bg: "bg-teal-50", border: "border-teal-200/70", text: "text-teal-700" };
}

function LazyCategoryRail({
  category,
  lat,
  lng,
  storeSlug,
}: {
  category: CategoryItem;
  lat: number;
  lng: number;
  storeSlug?: string;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ["market-rail", category.id, lat, lng, storeSlug ?? null],
    queryFn: () =>
      searchCatalog({
        lat,
        lng,
        in_stock_only: true,
        store: storeSlug,
        category: category.id,
        page_size: 12,
        sort: "relevance",
      }),
  });
  return (
    <ProductRail
      title={category.name}
      href={`/c/${category.id}`}
      items={data?.items || []}
      loading={isLoading}
    />
  );
}

function ProductRail({
  title,
  subtitle,
  icon,
  href,
  items,
  loading,
  priorityCount = 0,
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  href: string;
  items: ListingCard[];
  loading: boolean;
  priorityCount?: number;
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
          : items.map((p, i) => (
              <div key={`${p.product_id}-${p.store_slug}`} className="w-[168px] sm:w-[208px] h-[340px] sm:h-[356px] shrink-0 snap-start">
                <ProductCard item={p} priority={i < priorityCount} />
              </div>
            ))}
      </div>
    </section>
  );
}
