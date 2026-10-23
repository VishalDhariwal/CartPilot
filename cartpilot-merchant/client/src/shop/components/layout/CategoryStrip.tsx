import React, { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { Layers, Sparkles } from "lucide-react";
import { getCategories } from "../../api/market";
import { useCustomerLocation } from "../../hooks/useCustomerLocation";
import type { CategoryItem } from "../../api/types";

export function CategoryStrip() {
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [location] = useLocation();
  const { location: custLoc } = useCustomerLocation();

  useEffect(() => {
    getCategories({ lat: custLoc.lat, lng: custLoc.lng })
      .then((res) => {
        setCategories(res.categories || []);
      })
      .catch(() => {});
  }, [custLoc.lat, custLoc.lng]);

  if (!categories || categories.length === 0) return null;

  return (
    <div className="bg-white border-b border-slate-200/80 shadow-xs">
      <div className="max-w-7xl mx-auto px-4 sm:px-6">
        <div className="flex items-center gap-1 sm:gap-2 overflow-x-auto py-2.5 scrollbar-none text-xs">
          {/* Quick AI shortcut */}
          <Link
            href="/assistant"
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 font-bold hover:bg-teal-100/70 transition-all shadow-xs"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
            <span>AI Basket</span>
          </Link>

          <Link
            href="/search"
            className={`shrink-0 px-3 py-1.5 rounded-full font-semibold transition-colors ${
              location === "/search" && !window.location.search.includes("category=")
                ? "bg-slate-900 text-white"
                : "text-slate-700 hover:bg-slate-100"
            }`}
          >
            All Items
          </Link>

          {categories.slice(0, 14).map((c) => {
            const isActive = location === `/c/${c.id}`;
            return (
              <Link
                key={c.id}
                href={`/c/${c.id}`}
                className={`shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-full font-medium transition-colors ${
                  isActive
                    ? "bg-teal-700 text-white font-bold"
                    : "text-slate-700 hover:bg-slate-100"
                }`}
              >
                <span>{c.name}</span>
                {c.product_count > 0 && (
                  <span
                    className={`text-[10px] px-1 rounded-full ${
                      isActive ? "bg-teal-800 text-teal-100" : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {c.product_count}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}
