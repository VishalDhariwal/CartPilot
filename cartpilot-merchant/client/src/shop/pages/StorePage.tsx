import React, { useState, useEffect } from "react";
import { useParams, Link } from "wouter";
import {
  Store,
  MapPin,
  Phone,
  Clock,
  Bike,
  ShoppingBag,
  ArrowLeft,
  Search,
  Star,
  Sparkles,
} from "lucide-react";
import { getStoreProfile, searchCatalog } from "../api/market";
import type { StoreProfile, ListingCard } from "../api/types";
import { ProductGrid } from "../components/product/ProductGrid";
import { ProductCard } from "../components/product/ProductCard";
import { formatINR } from "../lib/format";
import { platformApi } from "@/lib/api/platform";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";

export function StorePage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;

  const [profile, setProfile] = useState<StoreProfile | null>(null);
  const [products, setProducts] = useState<ListingCard[]>([]);
  const [page, setPage] = useState(1);
  const pageSize = 24;
  const [total, setTotal] = useState(0);
  const totalPages = Math.ceil(total / pageSize) || 1;

  const [nearbyRecs, setNearbyRecs] = useState<ListingCard[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reviewsData, setReviewsData] = useState<{
    avg?: number | null;
    count?: number;
    distribution?: Record<string, number>;
    recent?: Array<{
      stars: number;
      tags: string[];
      comment?: string;
      store_reply?: string;
      created_at: string;
      customer_first_name?: string;
    }>;
  } | null>(null);

  useEffect(() => {
    if (!slug) return;
    getStoreProfile(slug)
      .then((data) => setProfile(data))
      .catch((err) => setError(err.message || "Store not found."));

    platformApi
      .getStorePublicRatings(slug)
      .then((data: any) => setReviewsData(data))
      .catch(() => {});
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    let alive = true;
    setLoading(true);
    searchCatalog({
      store: slug,
      category: selectedCategory || undefined,
      q: searchQuery.trim() || undefined,
      page,
      page_size: pageSize,
    })
      .then((res) => {
        if (!alive) return;
        setProducts(res.items || []);
        setTotal(res.total || 0);
      })
      .catch(() => {
        if (!alive) return;
        setProducts([]);
        setTotal(0);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [slug, selectedCategory, searchQuery, page]);

  // When store has no items, recommend items from other nearby stores
  useEffect(() => {
    if (!slug || loading || products.length > 0) {
      setNearbyRecs([]);
      return;
    }
    let alive = true;
    searchCatalog({
      in_stock_only: true,
      page_size: 16,
      sort: "relevance",
    })
      .then((res) => {
        if (!alive) return;
        const others = (res.items || []).filter((i) => i.store_slug !== slug);
        setNearbyRecs(others);
      })
      .catch(() => alive && setNearbyRecs([]));
    return () => {
      alive = false;
    };
  }, [slug, loading, products.length]);

  const handleCategorySelect = (catId: string | null) => {
    setSelectedCategory(catId);
    setPage(1);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
  };

  if (error || (!loading && !profile)) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <h2 className="text-xl font-bold text-slate-800">Store Not Found</h2>
        <p className="text-sm text-slate-500">
          We could not find the store you were looking for.
        </p>
        <Link
          href="/"
          className="inline-block px-5 py-2.5 rounded-xl bg-teal-700 text-white font-bold text-xs"
        >
          Return Home
        </Link>
      </div>
    );
  }

  const modes = profile?.fulfillment_modes || ["delivery", "pickup"];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-6">
      {/* Back button */}
      <div>
        <Link
          href="/search"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-teal-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Browse All Stores</span>
        </Link>
      </div>

      {/* Store Header Banner (reserved skeleton while loading prevents CLS) */}
      {!profile ? (
        <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs space-y-5 animate-pulse">
          <div className="flex items-start gap-4">
            <div className="w-14 h-14 rounded-2xl bg-slate-200 shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-7 w-52 bg-slate-200 rounded-lg" />
              <div className="h-4 w-64 bg-slate-100 rounded" />
              <div className="h-4 w-36 bg-slate-100 rounded" />
            </div>
          </div>
          <div className="pt-4 border-t border-slate-100 flex gap-4">
            <div className="h-4 w-28 bg-slate-100 rounded" />
            <div className="h-4 w-28 bg-slate-100 rounded" />
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-teal-700 text-white flex items-center justify-center font-bold text-2xl shadow-sm shrink-0">
                <Store className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                    {profile.name}
                  </h1>
                  {(profile.rating_count ?? 0) >= 3 && profile.rating_avg != null && (
                    <span className="inline-flex items-center gap-1 text-xs font-extrabold text-amber-900 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                      <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                      <span>{profile.rating_avg}</span>
                      <span className="text-amber-700 font-normal">({profile.rating_count})</span>
                    </span>
                  )}
                </div>
                <p className="text-xs sm:text-sm text-slate-500 flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>{profile.address}</span>
                </p>
                {profile.phone && (
                  <p className="text-xs text-slate-500 flex items-center gap-1.5 pt-0.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>{profile.phone}</span>
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 self-start">
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-full ${
                  profile.is_open
                    ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    profile.is_open ? "bg-emerald-500" : "bg-slate-400"
                  }`}
                />
                {profile.is_open ? "Open Now" : "Currently Closed"}
              </span>
            </div>
          </div>

          {/* Delivery & Min order details */}
          <div className="flex flex-wrap items-center gap-4 pt-4 border-t border-slate-100 text-xs text-slate-600">
            <div className="flex items-center gap-1.5">
              <Bike className="w-4 h-4 text-teal-700" />
              <span>
                {profile.delivery_fee_paise == null ? (
                  "No delivery from this store (pickup only)"
                ) : (
                  <>
                    Delivery Fee:{" "}
                    <strong>
                      {profile.delivery_fee_paise === 0 ? "Free delivery" : formatINR(profile.delivery_fee_paise)}
                    </strong>
                  </>
                )}
              </span>
            </div>

            {profile.min_order_paise > 0 && (
              <div className="flex items-center gap-1.5">
                <ShoppingBag className="w-4 h-4 text-teal-700" />
                <span>
                  Min Order: <strong>{formatINR(profile.min_order_paise)}</strong>
                </span>
              </div>
            )}

            <div className="flex items-center gap-1.5 text-slate-500">
              <Clock className="w-4 h-4 text-slate-400" />
              <span>Radius: {profile.delivery_radius_km || 10} km</span>
            </div>
          </div>
        </div>
      )}

      {/* In-store Search & Category Tabs */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Category Tabs */}
          {profile?.categories && profile.categories.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none text-xs">
              <button
                type="button"
                onClick={() => handleCategorySelect(null)}
                className={`px-3.5 py-1.5 rounded-full font-bold transition-colors shrink-0 ${
                  !selectedCategory
                    ? "bg-teal-700 text-white"
                    : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
                }`}
              >
                All Items
              </button>

              {profile.categories.map((c) => {
                const isSelected = selectedCategory === c.category_id;
                return (
                  <button
                    key={c.category_id}
                    type="button"
                    onClick={() => handleCategorySelect(c.category_id)}
                    className={`px-3.5 py-1.5 rounded-full font-medium transition-colors shrink-0 ${
                      isSelected
                        ? "bg-teal-700 text-white font-bold"
                        : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {c.category_name}
                  </button>
                );
              })}
            </div>
          )}

          {/* In-Store Search Bar */}
          <form onSubmit={handleSearchSubmit} className="relative w-full sm:w-64 shrink-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search in this store..."
              className="w-full pl-9 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
            />
          </form>
        </div>

        {/* Product Grid */}
        <ProductGrid
          items={products}
          loading={loading}
          emptyTitle="No products found in this store"
          emptyDescription="This store doesn't have products matching this view right now. Check out available items from other nearby stores below."
        />

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="pt-6 flex justify-center">
            <Pagination>
              <PaginationContent>
                {page > 1 && (
                  <PaginationItem>
                    <PaginationPrevious
                      onClick={() => {
                        setPage((p) => Math.max(1, p - 1));
                        window.scrollTo({ top: 300, behavior: "smooth" });
                      }}
                      className="cursor-pointer"
                    />
                  </PaginationItem>
                )}

                {Array.from({ length: Math.min(totalPages, 5) }).map((_, idx) => {
                  const pNum = idx + 1;
                  return (
                    <PaginationItem key={pNum}>
                      <PaginationLink
                        isActive={page === pNum}
                        onClick={() => {
                          setPage(pNum);
                          window.scrollTo({ top: 300, behavior: "smooth" });
                        }}
                        className="cursor-pointer"
                      >
                        {pNum}
                      </PaginationLink>
                    </PaginationItem>
                  );
                })}

                {page < totalPages && (
                  <PaginationItem>
                    <PaginationNext
                      onClick={() => {
                        setPage((p) => Math.min(totalPages, p + 1));
                        window.scrollTo({ top: 300, behavior: "smooth" });
                      }}
                      className="cursor-pointer"
                    />
                  </PaginationItem>
                )}
              </PaginationContent>
            </Pagination>
          </div>
        )}

        {!loading && products.length === 0 && nearbyRecs.length > 0 && (
          <div className="pt-8 border-t border-slate-200 space-y-4">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-500" />
              <div>
                <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900">
                  Recommended from other nearby stores
                </h3>
                <p className="text-xs text-slate-500">
                  Popular items available for pickup or delivery from nearby stores
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
              {nearbyRecs.map((it) => (
                <ProductCard key={`${it.product_id}-${it.store_slug}`} item={it} />
              ))}
            </div>
          </div>
        )}

        {/* Customer Reviews Section (Spec 13 §3.3) */}
        {reviewsData && reviewsData.count != null && reviewsData.count >= 3 && (
          <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs space-y-6 mt-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <h3 className="text-lg font-black text-slate-900 tracking-tight">Customer Reviews</h3>
                <p className="text-xs text-slate-500">Verified shopper feedback on completed orders</p>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1.5 text-amber-500 font-extrabold text-xl">
                  <Star className="w-5 h-5 fill-amber-500" />
                  <span className="text-slate-900">{reviewsData.avg}</span>
                </div>
                <span className="text-xs text-slate-400 font-medium">({reviewsData.count} ratings)</span>
              </div>
            </div>

            {reviewsData.recent && reviewsData.recent.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {reviewsData.recent.map((rev: any, idx: number) => (
                  <div key={idx} className="p-4 rounded-2xl bg-slate-50 border border-slate-200/70 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">{rev.customer_first_name || "Shopper"}</span>
                      <div className="flex items-center gap-0.5">
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star
                            key={s}
                            className={`w-3.5 h-3.5 ${
                              s <= rev.stars ? "text-amber-400 fill-amber-400" : "text-slate-200"
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                    {rev.tags && rev.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {rev.tags.map((t: string) => (
                          <span
                            key={t}
                            className="px-2 py-0.5 rounded-full bg-white text-slate-600 text-[10px] font-semibold border border-slate-200"
                          >
                            #{t.replace(/_/g, " ")}
                          </span>
                        ))}
                      </div>
                    )}
                    {rev.comment && <p className="text-slate-700 italic leading-relaxed">"{rev.comment}"</p>}
                    {rev.store_reply && (
                      <div className="p-2.5 bg-white border border-teal-200 rounded-xl space-y-0.5 text-[11px] mt-1">
                        <span className="font-bold text-teal-900">Reply from Store:</span>
                        <p className="text-teal-950">{rev.store_reply}</p>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400 italic">No text reviews written yet.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
