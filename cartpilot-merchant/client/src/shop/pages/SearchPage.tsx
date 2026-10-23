import React, { useState, useEffect } from "react";
import { useParams, useLocation } from "wouter";
import { searchCatalog } from "../api/market";
import { useCustomerLocation } from "../hooks/useCustomerLocation";
import { useStoreSelection } from "../hooks/useStoreSelection";
import { useSearchParamsState } from "../hooks/useSearchParamsState";
import type { SearchResponse, ListingCard, SearchFacets } from "../api/types";
import { FilterSidebar } from "../components/search/FilterSidebar";
import { SortBar } from "../components/search/SortBar";
import { ProductGrid } from "../components/product/ProductGrid";
import { Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "@/components/ui/pagination";

interface SearchPageProps {
  categoryId?: string;
}

export function SearchPage({ categoryId: propCategoryId }: SearchPageProps) {
  const params = useParams<{ categoryId?: string }>();
  const activeCategoryId = propCategoryId || params.categoryId;
  const { location: custLoc } = useCustomerLocation();
  const { selectedStore } = useStoreSelection();
  const { searchParams, setParam, setParams } = useSearchParamsState();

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
  const activeCategoryObj = facets.categories.find(
    (c) => c.id === activeCategoryId
  );
  const activeCategoryName = activeCategoryObj?.name;

  const handleBrandToggle = (brandName: string) => {
    const next = selectedBrands.includes(brandName)
      ? selectedBrands.filter((b) => b !== brandName)
      : [...selectedBrands, brandName];
    setParams({ brand: next, page: "1" });
  };

  const handleCategoryChange = (catId: string | null) => {
    if (catId) {
      window.location.href = `/c/${catId}`;
    } else {
      window.location.href = `/search`;
    }
  };

  const handleClearAll = () => {
    if (activeCategoryId) {
      window.location.href = `/c/${activeCategoryId}`;
    } else {
      window.location.href = `/search`;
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

          <ProductGrid
            items={items}
            loading={loading}
            emptyTitle={q ? `No results for '${q}'` : "No products found"}
            emptyDescription={
              q
                ? "Try checking your spelling, removing filters, or asking the assistant to find similar items."
                : "Try adjusting your price range or brand filters."
            }
            emptyAction={
              hasFiltersActive(activeCategoryId, selectedBrands, inStockOnly, minPrice, maxPrice)
                ? { label: "Clear Filters", onClick: handleClearAll }
                : undefined
            }
            emptySecondaryAction={{
              label: "Ask the Assistant",
              href: `/assistant?q=${encodeURIComponent(q || "groceries")}`,
            }}
          />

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
