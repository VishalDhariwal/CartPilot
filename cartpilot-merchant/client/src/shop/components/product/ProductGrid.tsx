import React from "react";
import type { ListingCard } from "../../api/types";
import { ProductCard } from "./ProductCard";
import { ProductGridSkeleton } from "../common/Skeletons";
import { EmptyState } from "../common/EmptyState";
import { useAuth } from "@/contexts/AuthContext";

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
  emptyDescription,
  emptyAction,
  emptySecondaryAction,
  className = "",
}: ProductGridProps) {
  const { isAuthenticated } = useAuth();
  const resolvedEmptyDescription =
    emptyDescription ??
    (isAuthenticated
      ? "Try adjusting your filters, searching for something else, or ask our AI assistant."
      : "Try adjusting your filters or searching for something else.");
  if (loading) {
    return <ProductGridSkeleton count={10} />;
  }

  if (!items || items.length === 0) {
    return (
      <EmptyState
        title={emptyTitle}
        description={resolvedEmptyDescription}
        action={emptyAction}
        secondaryAction={
          emptySecondaryAction ??
          (isAuthenticated
            ? {
                label: "Ask the Assistant",
                href: "/assistant",
              }
            : undefined)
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
