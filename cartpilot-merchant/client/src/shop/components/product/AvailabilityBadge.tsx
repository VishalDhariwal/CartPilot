import React from "react";

interface AvailabilityBadgeProps {
  availability: "in_stock" | "few_left" | "out_of_stock" | string;
  size?: "sm" | "md";
  className?: string;
}

export function AvailabilityBadge({
  availability,
  size = "md",
  className = "",
}: AvailabilityBadgeProps) {
  const sizeClasses = {
    sm: "text-[10px] px-1.5 py-0.5",
    md: "text-xs px-2 py-0.5",
  };

  if (availability === "few_left") {
    return (
      <span
        className={`inline-flex items-center font-medium rounded-full bg-amber-50 text-amber-800 border border-amber-200/80 ${sizeClasses[size]} ${className}`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 mr-1.5 animate-pulse" />
        Few left
      </span>
    );
  }

  if (availability === "out_of_stock") {
    return (
      <span
        className={`inline-flex items-center font-medium rounded-full bg-rose-50 text-rose-700 border border-rose-200/80 ${sizeClasses[size]} ${className}`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-rose-500 mr-1.5" />
        Out of stock
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center font-medium rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/80 ${sizeClasses[size]} ${className}`}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1.5" />
      In stock
    </span>
  );
}
