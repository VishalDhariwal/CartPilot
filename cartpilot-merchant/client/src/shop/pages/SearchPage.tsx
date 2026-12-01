import React, { useState, useEffect } from "react";
import { useParams, useLocation } from "wouter";
import { searchCatalog, getNearbyStores } from "../api/market";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { useStoreSelection } from "../hooks/useStoreSelection";
import { useSearchParamsState } from "../hooks/useSearchParamsState";
import type { SearchResponse, ListingCard, SearchFacets, StoreProfile } from "../api/types";
import { FilterSidebar } from "../components/search/FilterSidebar";
import { SortBar } from "../components/search/SortBar";
import { ProductGrid } from "../components/product/ProductGrid";
import { StoreCard } from "../components/store/StoreCard";
import { Store, Sparkles } from "lucide-react";
import { ProductCard } from "../components/product/ProductCard";
import { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "@/components/ui/pagination";
import { useAuth } from "@/contexts/AuthContext";

interface SearchPageProps {
  categoryId?: string;
}

export function SearchPage({ categoryId: propCategoryId }: SearchPageProps) {
  const params = useParams<{ categoryId?: string }>();
  const [, setLocation] = useLocation();
  const { location: custLoc } = useCustomerLocation();
  const { selectedStore, clearStore } = useStoreSelection();
  const { searchParams, setParam, setParams } = useSearchParamsState();
  const { isAuthenticated } = useAuth();

  const activeCategoryId =
    propCategoryId ||
    params.categoryId ||
    searchParams.get("category") ||
    searchParams.get("categoryId") ||
    undefined;

  const q = searchParams.get("q") || "";
  const sort = (searchParams.get("sort") as any) || "relevance";
  const inStockOnly = searchParams.get("in_stock_only") === "true";
  const page = parseInt(searchParams.get("page") || "1", 10);
  const minPriceStr = searchParams.get("min_price_paise");
  const maxPriceStr = searchParams.get("max_price_paise");
  const minPrice = minPriceStr ? parseInt(minPriceStr, 10) : undefined;
  const maxPrice = maxPriceStr ? parseInt(maxPriceStr, 10) : undefined;

  // Multi-brand filter
  const selectedBrands = searchParams.getAll("brand");

  const [searchData, setSearchData] = useState<SearchResponse | null>(null);
  const [matchingStores, setMatchingStores] = useState<StoreProfile[]>([]);
  const [otherStoreRecs, setOtherStoreRecs] = useState<ListingCard[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    searchCatalog({
      q: q || undefined,
      category: activeCategoryId || undefined,
      store: selectedStore?.slug || undefined,
      brand: selectedBrands.length > 0 ? selectedBrands : undefined,
      min_price_paise: minPrice,
      max_price_paise: maxPrice,
      in_stock_only: inStockOnly,
      sort,
      page,
      page_size: 24,
      lat: custLoc.lat,
      lng: custLoc.lng,
    })
      .then((data) => {
        setSearchData(data);
      })
      .catch(() => {})
      .finally(() => setLoading(false));

    if (q.trim()) {
      getNearbyStores({ q: q.trim(), lat: custLoc.lat, lng: custLoc.lng })
        .then((res) => setMatchingStores(res.stores || []))
        .catch(() => setMatchingStores([]));
    } else {
      setMatchingStores([]);
    }
  }, [
    q,
    activeCategoryId,
    selectedStore?.slug,
    selectedBrands.join(","),
    minPrice,
    maxPrice,
    inStockOnly,
    sort,
    page,
    custLoc.lat,
    custLoc.lng,
  ]);

  // When a specific store is selected and has no matching items, fetch recommendations from other stores
  useEffect(() => {
    if (!selectedStore?.slug || loading || (searchData?.items && searchData.items.length > 0)) {
      setOtherStoreRecs([]);
      return;
    }
    let alive = true;
    searchCatalog({
      q: q || undefined,
      category: activeCategoryId || undefined,
      in_stock_only: true,
      page_size: 16,
      lat: custLoc.lat,
      lng: custLoc.lng,
      sort: "relevance",
    })
      .then((res) => {
        if (!alive) return;
        const others = (res.items || []).filter((i) => i.store_slug !== selectedStore.slug);
        setOtherStoreRecs(others);
      })
      .catch(() => alive && setOtherStoreRecs([]));
    return () => {
      alive = false;
    };
  }, [selectedStore?.slug, loading, searchData?.items?.length, activeCategoryId, q, custLoc.lat, custLoc.lng]);

  const items = searchData?.items || [];
  const total = searchData?.total || 0;
  const pageSize = searchData?.page_size || 24;
  const totalPages = Math.ceil(total / pageSize) || 1;
  const facets: SearchFacets = searchData?.facets || {
    categories: [],
    brands: [],
    price: { min_paise: 0, max_paise: 100000 },
  };

  // Find active category name for sort bar tag
  const activeCategoryObj = (facets.categories || []).find(
    (c) => c.id === activeCategoryId
  );
  const activeCategoryName =
    activeCategoryObj?.name ||
    (activeCategoryId
      ? activeCategoryId.replace(/^cat_/, "").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase())
      : undefined);

  const handleBrandToggle = (brandName: string) => {
    const next = selectedBrands.includes(brandName)
      ? selectedBrands.filter((b) => b !== brandName)
      : [...selectedBrands, brandName];
    setParams({ brand: next, page: "1" });
  };

  const handleCategoryChange = (catId: string | null) => {
    if (catId) {
      setLocation(`/c/${catId}`);
    } else {
      setLocation(`/search`);
    }
  };

  const handleClearAll = () => {
    if (activeCategoryId) {
      setLocation(`/c/${activeCategoryId}`);
    } else {
      setLocation(`/search`);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-6">
      <div className="flex gap-6 items-start">
        {/* Left Filter Sidebar (desktop) */}
        <FilterSidebar
          facets={facets}
          selectedCategory={activeCategoryId}
          selectedBrands={selectedBrands}
          inStockOnly={inStockOnly}
          minPrice={minPrice}
          maxPrice={maxPrice}
          onCategoryChange={handleCategoryChange}
          onBrandToggle={handleBrandToggle}
          onInStockToggle={(val) => setParam("in_stock_only", val ? "true" : null)}
          onPriceChange={(min, max) =>
            setParams({
              min_price_paise: min !== undefined ? String(min) : null,
              max_price_paise: max !== undefined ? String(max) : null,
              page: "1",
            })
          }
          onClearAll={handleClearAll}
          className="hidden md:block"
        />

        {/* Right Product Grid Area */}
        <div className="flex-1 min-w-0 space-y-4">
          <SortBar
            total={total}
            sort={sort}
            onSortChange={(s) => setParam("sort", s)}
            activeCategoryName={activeCategoryName}
            activeBrands={selectedBrands}
            inStockOnly={inStockOnly}
            minPrice={minPrice}
            maxPrice={maxPrice}
            onRemoveCategory={() => (window.location.href = "/search")}
            onRemoveBrand={(b) => handleBrandToggle(b)}
            onRemoveInStock={() => setParam("in_stock_only", null)}
            onRemovePrice={() =>
              setParams({ min_price_paise: null, max_price_paise: null })
            }
          />

          {/* Smart Recipe Recommendation Banner */}
          {searchData?.recipe && (
            <div className="bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-amber-500/5 border border-amber-300 dark:border-amber-700/60 rounded-2xl p-4 sm:p-5 shadow-xs transition-all">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white flex items-center justify-center text-2xl shrink-0 shadow-sm">
                    {searchData.recipe.emoji || "🥘"}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] uppercase tracking-wider font-extrabold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/70 px-2.5 py-0.5 rounded-full border border-amber-300/60 dark:border-amber-700/50">
                        Smart Recipe Search
                      </span>
                      <h3 className="font-extrabold text-base text-slate-900 dark:text-white">
                        Cooking {searchData.recipe.name}?
                      </h3>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 max-w-xl">
                      {searchData.recipe.description || "Here are the grocery ingredients you need for this recipe:"}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                      <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">Ingredients:</span>
                      {searchData.recipe.ingredients.map((ing: string) => (
                        <button
                          key={ing}
                          type="button"
                          onClick={() => {
                            const cleanTerm = ing.split("(")[0].trim().split("/")[0].trim();
                            setLocation(`/search?q=${encodeURIComponent(cleanTerm)}`);
                          }}
                          className="inline-flex items-center text-xs font-semibold px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-amber-200 dark:border-slate-700 shadow-2xs transition-all cursor-pointer hover:border-amber-400"
                          title={`Search ${ing}`}
                        >
                          <span className="text-emerald-600 dark:text-emerald-400 font-bold mr-1">✓</span>
                          {ing}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {matchingStores.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs space-y-3">
              <div className="flex items-center gap-2">
                <Store className="w-4 h-4 text-teal-700" />
                <h3 className="font-bold text-xs uppercase tracking-wider text-slate-700">
                  Matching Shops ({matchingStores.length})
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {matchingStores.slice(0, 3).map((st) => (
                  <StoreCard key={st.id} store={st} />
                ))}
              </div>
            </div>
          )}

          <ProductGrid
            items={items}
            loading={loading}
            emptyTitle={
              selectedStore && items.length === 0
                ? `No products found at ${selectedStore.name}`
                : q
                ? `No results for '${q}'`
                : "No products found"
            }
            emptyDescription={
              selectedStore && items.length === 0
                ? `${selectedStore.name} currently has no products matching this view. Check out available items from other nearby stores below.`
                : q
                ? isAuthenticated
                  ? "Try checking your spelling, removing filters, or asking the assistant to find similar items."
                  : "Try checking your spelling or removing filters."
                : "Try adjusting your price range or brand filters."
            }
            emptyAction={
              selectedStore && items.length === 0
                ? { label: "Browse all stores", onClick: clearStore }
                : hasFiltersActive(activeCategoryId, selectedBrands, inStockOnly, minPrice, maxPrice)
                ? { label: "Clear Filters", onClick: handleClearAll }
                : undefined
            }
            emptySecondaryAction={
              isAuthenticated
                ? {
                    label: "Ask the Assistant",
                    href: `/assistant?q=${encodeURIComponent(q || "groceries")}`,
                  }
                : undefined
            }
          />

          {!loading && items.length === 0 && selectedStore && otherStoreRecs.length > 0 && (
            <div className="pt-8 border-t border-slate-200 space-y-4">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-amber-500" />
                <div>
                  <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900">
                    Recommended from other nearby stores
                  </h3>
                  <p className="text-xs text-slate-500">
                    Items matching this view available at other local stores
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
                {otherStoreRecs.map((it) => (
                  <ProductCard key={`${it.product_id}-${it.store_slug}`} item={it} />
                ))}
              </div>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="pt-6 flex justify-center">
              <Pagination>
                <PaginationContent>
                  {page > 1 && (
                    <PaginationItem>
                      <PaginationPrevious
                        onClick={() => setParam("page", String(page - 1))}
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
                          onClick={() => setParam("page", String(pNum))}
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
                        onClick={() => setParam("page", String(page + 1))}
                        className="cursor-pointer"
                      />
                    </PaginationItem>
                  )}
                </PaginationContent>
              </Pagination>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function hasFiltersActive(
  category?: string,
  brands?: string[],
  inStock?: boolean,
  min?: number,
  max?: number
): boolean {
  return (
    Boolean(category) ||
    (brands && brands.length > 0) ||
    Boolean(inStock) ||
    min !== undefined ||
    max !== undefined
  );
}
