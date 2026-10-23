import React from "react";
import { ArrowUpDown, X } from "lucide-react";
import { formatINR } from "../../lib/format";

interface SortBarProps {
  total: number;
  sort: string;
  onSortChange: (sort: string) => void;
  activeCategoryName?: string;
  activeBrands?: string[];
  inStockOnly?: boolean;
  minPrice?: number;
  maxPrice?: number;
  onRemoveCategory?: () => void;
  onRemoveBrand?: (brand: string) => void;
  onRemoveInStock?: () => void;
  onRemovePrice?: () => void;
  className?: string;
}

export function SortBar({
  total,
  sort,
  onSortChange,
  activeCategoryName,
  activeBrands = [],
  inStockOnly,
  minPrice,
  maxPrice,
  onRemoveCategory,
  onRemoveBrand,
  onRemoveInStock,
  onRemovePrice,
  className = "",
}: SortBarProps) {
  const hasPills =
    Boolean(activeCategoryName) ||
    activeBrands.length > 0 ||
    Boolean(inStockOnly) ||
    minPrice !== undefined ||
    maxPrice !== undefined;

  return (
    <div className={`space-y-2.5 ${className}`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 sm:px-4 rounded-xl border border-slate-200/90 shadow-sm">
        <div className="text-xs sm:text-sm font-semibold text-slate-800">
          Showing <span className="font-bold text-slate-900">{total}</span>{" "}
          {total === 1 ? "product" : "products"}
        </div>

        <div className="flex items-center gap-2 self-end sm:self-auto">
          <label
            htmlFor="shop-sort-select"
            className="text-xs font-medium text-slate-500 inline-flex items-center gap-1 shrink-0"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
            <span>Sort by:</span>
          </label>

          <select
            id="shop-sort-select"
            value={sort}
            onChange={(e) => onSortChange(e.target.value)}
            className="text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-teal-600 cursor-pointer"
          >
            <option value="relevance">Relevance</option>
            <option value="price_asc">Price: Low to High</option>
            <option value="price_desc">Price: High to Low</option>
            <option value="distance">Distance: Nearest First</option>
            <option value="newest">Newest First</option>
          </select>
        </div>
      </div>

      {/* Active filter tags/pills */}
      {hasPills && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-[11px] text-slate-400 font-medium">Applied:</span>

          {activeCategoryName && (
            <span className="inline-flex items-center gap-1 bg-teal-50 text-teal-800 text-xs font-medium px-2 py-0.5 rounded-full border border-teal-200">
              <span>{activeCategoryName}</span>
              {onRemoveCategory && (
                <button
                  type="button"
                  onClick={onRemoveCategory}
                  className="hover:text-teal-950 focus:outline-none"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          )}

          {activeBrands.map((b) => (
            <span
              key={b}
              className="inline-flex items-center gap-1 bg-teal-50 text-teal-800 text-xs font-medium px-2 py-0.5 rounded-full border border-teal-200"
            >
              <span>{b}</span>
              {onRemoveBrand && (
                <button
                  type="button"
                  onClick={() => onRemoveBrand(b)}
                  className="hover:text-teal-950 focus:outline-none"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          ))}

          {inStockOnly && (
            <span className="inline-flex items-center gap-1 bg-teal-50 text-teal-800 text-xs font-medium px-2 py-0.5 rounded-full border border-teal-200">
              <span>In-stock only</span>
              {onRemoveInStock && (
                <button
                  type="button"
                  onClick={onRemoveInStock}
                  className="hover:text-teal-950 focus:outline-none"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          )}

          {(minPrice !== undefined || maxPrice !== undefined) && (
            <span className="inline-flex items-center gap-1 bg-teal-50 text-teal-800 text-xs font-medium px-2 py-0.5 rounded-full border border-teal-200">
              <span>
                {minPrice !== undefined ? formatINR(minPrice) : "₹0"} -{" "}
                {maxPrice !== undefined ? formatINR(maxPrice) : "Above"}
              </span>
              {onRemovePrice && (
                <button
                  type="button"
                  onClick={onRemovePrice}
                  className="hover:text-teal-950 focus:outline-none"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
