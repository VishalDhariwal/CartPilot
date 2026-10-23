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
} from "lucide-react";
import { getStoreProfile, searchCatalog } from "../api/market";
import type { StoreProfile, ListingCard } from "../api/types";
import { ProductGrid } from "../components/product/ProductGrid";
import { formatINR } from "../lib/format";

export function StorePage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;

  const [profile, setProfile] = useState<StoreProfile | null>(null);
  const [products, setProducts] = useState<ListingCard[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    getStoreProfile(slug)
      .then((data) => {
        setProfile(data);
        return searchCatalog({
          store: slug,
          page_size: 40,
        });
      })
      .then((res) => {
        setProducts(res.items || []);
      })
      .catch((err) => {
        setError(err.message || "Store not found.");
      })
      .finally(() => setLoading(false));
  }, [slug]);

  const handleCategorySelect = (catId: string | null) => {
    setSelectedCategory(catId);
    setLoading(true);
    searchCatalog({
      store: slug,
      category: catId || undefined,
      q: searchQuery || undefined,
      page_size: 40,
    })
      .then((res) => setProducts(res.items || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    searchCatalog({
      store: slug,
      category: selectedCategory || undefined,
      q: searchQuery.trim() || undefined,
      page_size: 40,
    })
      .then((res) => setProducts(res.items || []))
      .catch(() => {})
      .finally(() => setLoading(false));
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

      {/* Store Header Banner */}
      {profile && (
        <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-teal-700 text-white flex items-center justify-center font-bold text-2xl shadow-sm shrink-0">
                <Store className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                  {profile.name}
                </h1>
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
          emptyDescription="Try selecting another category or searching for different keywords."
        />
      </div>
    </div>
  );
}
