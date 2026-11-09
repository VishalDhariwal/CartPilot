import React, { useState } from "react";
import { Check, X, SlidersHorizontal, RotateCcw, Search } from "lucide-react";
import type { SearchFacets } from "../../api/types";
import { formatINR } from "../../lib/format";

const CATEGORY_NAMES: Record<string, string> = {
  cat_stationery: "Stationery & Office",
  cat_electronics: "Electronics Accessories",
  cat_pharma: "Pharma",
  cat_tobacco: "Tobacco & Pan",
  cat_alcohol: "Alcohol",
  cat_grocery: "Grocery & Staples",
  cat_dairy: "Dairy & Breakfast",
  cat_beverages: "Beverages",
  cat_snacks: "Snacks & Munchies",
  cat_personal_care: "Personal Care",
  cat_household: "Household Care",
  cat_baby_care: "Baby Care",
  cat_atta_flour: "Atta, Flours & Sooji",
  cat_rice: "Rice & Poha",
  cat_dals: "Dals & Pulses",
  cat_oils_ghee: "Oils & Ghee",
  cat_spices: "Masala & Spices",
  cat_dry_fruits: "Dry Fruits & Nuts",
  cat_instant: "Noodles, Breakfast & Ready to Eat",
  cat_bakery: "Bread & Bakery",
  cat_biscuits: "Biscuits & Cookies",
  cat_frozen: "Frozen & Ice Cream",
  cat_home_kitchen: "Home, Kitchen & Pooja",
};

export function formatCategoryLabel(raw?: string): string {
  if (!raw) return "";
  if (CATEGORY_NAMES[raw]) return CATEGORY_NAMES[raw];
  if (raw.startsWith("cat_") || raw.includes("_")) {
    const cleaned = raw.replace(/^cat_/, "").replace(/_/g, " ");
    return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return raw;
}

interface FilterSidebarProps {
  facets: SearchFacets;
  selectedCategory?: string;
  selectedBrands?: string[];
  inStockOnly?: boolean;
  minPrice?: number;
  maxPrice?: number;
  onCategoryChange: (id: string | null) => void;
  onBrandToggle: (brand: string) => void;
  onInStockToggle: (inStock: boolean) => void;
  onPriceChange: (min?: number, max?: number) => void;
  onClearAll: () => void;
  className?: string;
}

export function FilterSidebar({
  facets,
  selectedCategory,
  selectedBrands = [],
  inStockOnly = false,
  minPrice,
  maxPrice,
  onCategoryChange,
  onBrandToggle,
  onInStockToggle,
  onPriceChange,
  onClearAll,
  className = "",
}: FilterSidebarProps) {
  const [brandSearch, setBrandSearch] = useState("");
  const [minInput, setMinInput] = useState(minPrice ? String(minPrice / 100) : "");
  const [maxInput, setMaxInput] = useState(maxPrice ? String(maxPrice / 100) : "");

  const hasActiveFilters =
    Boolean(selectedCategory) ||
    selectedBrands.length > 0 ||
    inStockOnly ||
    minPrice !== undefined ||
    maxPrice !== undefined;

  const filteredBrands = (facets.brands || []).filter((b: any) => {
    const brandName = b.brand || b.name || "";
    return brandName.toLowerCase().includes(brandSearch.toLowerCase());
  });

  const handlePriceApply = (e: React.FormEvent) => {
    e.preventDefault();
    const minPaise = minInput ? Math.round(Number(minInput) * 100) : undefined;
    const maxPaise = maxInput ? Math.round(Number(maxInput) * 100) : undefined;
    onPriceChange(minPaise, maxPaise);
  };

  return (
    <aside
      className={`w-64 shrink-0 bg-white rounded-2xl border border-slate-200/90 p-4 space-y-6 shadow-sm self-start ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
          <SlidersHorizontal className="w-4 h-4 text-teal-700" />
          <span>Filters</span>
        </div>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClearAll}
            className="text-xs font-semibold text-rose-600 hover:text-rose-700 flex items-center gap-1 transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Clear All</span>
          </button>
        )}
      </div>

      {/* In-Stock Toggle */}
      <div className="flex items-center justify-between">
        <div>
          <span className="text-xs font-semibold text-slate-800">In-Stock Only</span>
          <p className="text-[11px] text-slate-400">Hide out of stock items</p>
        </div>
        <button
          type="button"
          onClick={() => onInStockToggle(!inStockOnly)}
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
            inStockOnly ? "bg-teal-700" : "bg-slate-200"
          }`}
          role="switch"
          aria-checked={inStockOnly}
        >
          <span
            className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
              inStockOnly ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      {/* Categories */}
      {facets.categories && facets.categories.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Categories
          </div>
          <div className="max-h-48 overflow-y-auto space-y-1 pr-1 text-xs">
            <button
              type="button"
              onClick={() => onCategoryChange(null)}
              className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between text-left transition-colors ${
                !selectedCategory
                  ? "bg-teal-50 font-bold text-teal-900"
                  : "hover:bg-slate-50 text-slate-700"
              }`}
            >
              <span>All Categories</span>
            </button>

            {facets.categories.map((c) => {
              const isSelected = selectedCategory === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onCategoryChange(c.id)}
                  className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between text-left transition-colors ${
                    isSelected
                      ? "bg-teal-50 font-bold text-teal-900"
                      : "hover:bg-slate-50 text-slate-700"
                  }`}
                >
                  <span className="truncate pr-2">{formatCategoryLabel(c.name || c.id)}</span>
                  <span className="text-[10px] text-slate-400 shrink-0 font-normal">
                    {(c as any).cnt ?? c.count ?? 0}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Brands */}
      {facets.brands && facets.brands.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Brands
          </div>

          {facets.brands.length > 6 && (
            <div className="relative mb-2">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                type="text"
                value={brandSearch}
                onChange={(e) => setBrandSearch(e.target.value)}
                placeholder="Find brand..."
                className="w-full pl-8 pr-2 py-1 bg-slate-50 border border-slate-200 rounded-md text-[11px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
              />
            </div>
          )}

          <div className="max-h-48 overflow-y-auto space-y-1 pr-1 text-xs">
            {filteredBrands.map((b: any) => {
              const brandName = b.brand || b.name || "";
              const count = b.cnt ?? b.count ?? 0;
              const isSelected = selectedBrands.includes(brandName);
              return (
                <label
                  key={brandName}
                  className="flex items-center justify-between p-1 rounded hover:bg-slate-50 cursor-pointer select-none"
                >
                  <div className="flex items-center gap-2 min-w-0 pr-2">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => onBrandToggle(brandName)}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600 w-3.5 h-3.5"
                    />
                    <span className="truncate text-slate-700">{brandName}</span>
                  </div>
                  <span className="text-[10px] text-slate-400 shrink-0 font-normal">
                    {count}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Price Range */}
      <div className="space-y-2 pt-2 border-t border-slate-100">
        <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
          Price (₹)
        </div>
        <form onSubmit={handlePriceApply} className="space-y-2 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="text-[10px] text-slate-400 block mb-0.5">Min</span>
              <input
                type="number"
                min="0"
                placeholder="0"
                value={minInput}
                onChange={(e) => setMinInput(e.target.value)}
                className="w-full px-2 py-1 bg-slate-50 border border-slate-200 rounded text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-teal-600"
              />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block mb-0.5">Max</span>
              <input
                type="number"
                min="0"
                placeholder="1000"
                value={maxInput}
                onChange={(e) => setMaxInput(e.target.value)}
                className="w-full px-2 py-1 bg-slate-50 border border-slate-200 rounded text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-teal-600"
              />
            </div>
          </div>
          <button
            type="submit"
            className="w-full py-1.5 bg-slate-100 hover:bg-teal-50 hover:text-teal-900 border border-slate-200 rounded text-xs font-semibold text-slate-700 transition-colors"
          >
            Apply Price
          </button>
        </form>
      </div>
    </aside>
  );
}
