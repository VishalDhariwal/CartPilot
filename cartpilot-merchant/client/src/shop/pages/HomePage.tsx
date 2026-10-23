import React, { useState, useEffect } from "react";
import { Link } from "wouter";
import {
  Sparkles,
  ArrowRight,
  Store as StoreIcon,
  ShoppingBag,
  Zap,
  TrendingUp,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { HERO_BANNERS } from "../config/banners";
import { getCategories, getNearbyStores, searchCatalog } from "../api/market";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import type { CategoryItem, StoreProfile, ListingCard } from "../api/types";
import { StoreCard } from "../components/store/StoreCard";
import { ProductCard } from "../components/product/ProductCard";
import { ProductGridSkeleton } from "../components/common/Skeletons";

export function HomePage() {
  const { location } = useCustomerLocation();
  const [currentSlide, setCurrentSlide] = useState(0);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [stores, setStores] = useState<StoreProfile[]>([]);
  const [popularProducts, setPopularProducts] = useState<ListingCard[]>([]);
  const [loading, setLoading] = useState(true);

  // Auto-advance hero carousel
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % HERO_BANNERS.length);
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      getCategories({ lat: location.lat, lng: location.lng }),
      getNearbyStores({ lat: location.lat, lng: location.lng, radius_km: 25 }),
      searchCatalog({
        lat: location.lat,
        lng: location.lng,
        in_stock_only: true,
        page_size: 10,
        sort: "relevance",
      }),
    ])
      .then(([catRes, storeRes, prodRes]) => {
        setCategories(catRes.categories || []);
        setStores(storeRes.stores || []);
        setPopularProducts(prodRes.items || []);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [location.lat, location.lng]);

  const activeBanner = HERO_BANNERS[currentSlide];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-8 md:space-y-12">
      {/* 1. Hero Banner Carousel */}
      <div className="relative rounded-2xl md:rounded-3xl overflow-hidden shadow-md">
        <div
          className={`p-6 sm:p-10 md:p-14 bg-gradient-to-r ${activeBanner.bgGradient} text-white flex flex-col justify-between min-h-[220px] sm:min-h-[280px] transition-all duration-500`}
        >
          <div className="max-w-2xl space-y-3">
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider px-3 py-1 rounded-full bg-white/10 backdrop-blur-md ${activeBanner.accentColor}`}
            >
              <Sparkles className="w-3.5 h-3.5 animate-pulse" />
              <span>{activeBanner.badge}</span>
            </span>

            <h1 className="text-xl sm:text-3xl md:text-4xl font-black tracking-tight text-white leading-tight">
              {activeBanner.title}
            </h1>

            <p className="text-xs sm:text-sm text-slate-200/90 leading-relaxed max-w-xl">
              {activeBanner.subtitle}
            </p>
          </div>

          <div className="pt-4 flex items-center justify-between">
            <Link
              href={activeBanner.ctaLink}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white text-slate-900 font-bold text-xs sm:text-sm hover:bg-slate-100 transition-all shadow-md active:scale-95"
            >
              <span>{activeBanner.ctaText}</span>
              <ArrowRight className="w-4 h-4" />
            </Link>

            {/* Slider controls */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setCurrentSlide(
                    (prev) => (prev - 1 + HERO_BANNERS.length) % HERO_BANNERS.length
                  )
                }
                className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white backdrop-blur-xs transition-colors"
                aria-label="Previous slide"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="flex gap-1.5 px-2">
                {HERO_BANNERS.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setCurrentSlide(idx)}
                    className={`h-2 rounded-full transition-all ${
                      idx === currentSlide ? "w-6 bg-white" : "w-2 bg-white/40"
                    }`}
                    aria-label={`Go to slide ${idx + 1}`}
                  />
                ))}
              </div>

              <button
                type="button"
                onClick={() =>
                  setCurrentSlide((prev) => (prev + 1) % HERO_BANNERS.length)
                }
                className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white backdrop-blur-xs transition-colors"
                aria-label="Next slide"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Category Tiles Grid */}
      {categories.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
                Shop by Category
              </h2>
              <p className="text-xs text-slate-500">
                Fresh produce, daily dairy, snacks, and home essentials
              </p>
            </div>
            <Link
              href="/search"
              className="text-xs font-bold text-teal-700 hover:text-teal-800 flex items-center gap-1 hover:underline"
            >
              <span>View All</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3 sm:gap-4">
            {categories.slice(0, 6).map((c) => (
              <Link
                key={c.id}
                href={`/c/${c.id}`}
                className="group p-4 bg-white rounded-2xl border border-slate-200/90 hover:border-teal-600/50 hover:shadow-md transition-all text-center flex flex-col items-center justify-between min-h-[110px]"
              >
                <div className="w-12 h-12 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-teal-800 font-bold group-hover:scale-105 transition-transform mb-2">
                  <ShoppingBag className="w-6 h-6" />
                </div>
                <div className="min-w-0 w-full">
                  <h4 className="text-xs font-bold text-slate-800 group-hover:text-teal-700 transition-colors truncate">
                    {c.name}
                  </h4>
                  <span className="text-[10px] text-slate-400">
                    {c.product_count} in stock
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* 3. Stores Near You Rail */}
      {stores.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                <StoreIcon className="w-5 h-5 text-teal-700" />
                <span>Stores Near You</span>
              </h2>
              <p className="text-xs text-slate-500">
                Fulfill orders directly from trusted neighborhood merchants
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {stores.slice(0, 3).map((s) => (
              <StoreCard key={s.id} store={s} />
            ))}
          </div>
        </section>
      )}

      {/* 4. Assistant Promo Card */}
      <section className="relative rounded-2xl bg-gradient-to-r from-teal-900 via-teal-800 to-indigo-950 p-6 sm:p-8 text-white shadow-md overflow-hidden">
        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
          <div className="space-y-2 max-w-xl">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-300 uppercase tracking-wider bg-white/10 px-2.5 py-0.5 rounded-full">
              <Sparkles className="w-3.5 h-3.5 animate-pulse" />
              <span>Smart Shopping Assistant</span>
            </span>
            <h3 className="text-lg sm:text-2xl font-black tracking-tight">
              Tell us what you need, we'll build the basket
            </h3>
            <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">
              Planning a party, cooking a special dinner, or need monthly staples under ₹1,000? Our assistant finds in-stock items from a single local store with guaranteed prices.
            </p>
          </div>

          <Link
            href="/assistant"
            className="shrink-0 px-6 py-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs sm:text-sm transition-all shadow-md flex items-center justify-center gap-2 active:scale-95 text-center"
          >
            <span>Try AI Basket</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </section>

      {/* 5. Popular Products Near You Rail */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-teal-700" />
              <span>Popular Near You</span>
            </h2>
            <p className="text-xs text-slate-500">
              Trending grocery items in high demand today
            </p>
          </div>
          <Link
            href="/search?sort=relevance"
            className="text-xs font-bold text-teal-700 hover:text-teal-800 flex items-center gap-1 hover:underline"
          >
            <span>Browse All</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        {loading ? (
          <ProductGridSkeleton count={5} />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 md:gap-4">
            {popularProducts.map((p) => (
              <ProductCard
                key={`${p.product_id}-${p.store_slug}`}
                item={p}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
