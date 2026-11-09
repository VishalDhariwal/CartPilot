import React from "react";
import type { ListingCard } from "../../api/types";
import { ProductCard } from "./ProductCard";
import { ProductGridSkeleton } from "../common/Skeletons";
import { EmptyState } from "../common/EmptyState";

interface ProductGridProps {
  items: ListingCard[];
  loading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: { label: string; onClick?: () => void; href?: string };
  emptySecondaryAction?: { label: string; onClick?: () => void; href?: string };
  className?: string;
}

export function ProductGrid({
  items,
  loading = false,
  emptyTitle = "No products found",
  emptyDescription = "Try adjusting your filters, searching for something else, or ask our AI assistant.",
  emptyAction,
  emptySecondaryAction,
  className = "",
}: ProductGridProps) {
  if (loading) {
    return <ProductGridSkeleton count={10} />;
  }

  if (!items || items.length === 0) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
        secondaryAction={
          emptySecondaryAction || {
            label: "Ask the Assistant",
            href: "/assistant",
          }
        }
      />
    );
  }

  return (
    <div
      className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-5 gap-3 md:gap-4 ${className}`}
    >
      {items.map((item) => (
        <ProductCard
          key={`${item.product_id}-${item.store_slug || item.store_id}`}
          item={item}
        />
      ))}
    </div>
  );
}
