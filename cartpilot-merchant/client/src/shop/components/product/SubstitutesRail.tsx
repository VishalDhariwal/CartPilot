import React from "react";
import { Link } from "wouter";
import { Sparkles, ArrowRight } from "lucide-react";
import type { ListingCard } from "../../api/types";
import { ProductCard } from "./ProductCard";
import { useAuth } from "@/contexts/AuthContext";

interface SubstitutesRailProps {
  substitutes: ListingCard[];
  title?: string;
  storeSlug?: string;
  className?: string;
}

export function SubstitutesRail({
  substitutes,
  title = "Similar in-stock items in this store",
  storeSlug,
  className = "",
}: SubstitutesRailProps) {
  const { isAuthenticated } = useAuth();
  if (!substitutes || substitutes.length === 0) return null;

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="flex items-center justify-between">
        <h3 className="text-base font-bold text-slate-900 tracking-tight flex items-center gap-2">
          <span>{title}</span>
        </h3>

        {isAuthenticated && (
          <Link
            href={`/assistant?q=alternatives`}
            className="text-xs font-semibold text-teal-700 hover:text-teal-800 flex items-center gap-1 hover:underline"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-500" />
            <span>Ask Assistant</span>
          </Link>
        )}
      </div>

      <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-none snap-x">
        {substitutes.map((item) => (
          <div
            key={item.product_id}
            className="w-48 sm:w-52 shrink-0 snap-start"
          >
            <ProductCard item={item} />
          </div>
        ))}
      </div>
    </div>
  );
}
