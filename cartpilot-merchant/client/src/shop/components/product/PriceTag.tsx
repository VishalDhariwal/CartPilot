import React from "react";
import { formatINR, formatDiscount } from "../../lib/format";

interface PriceTagProps {
  pricePaise: number;
  mrpPaise?: number | null;
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function PriceTag({
  pricePaise,
  mrpPaise,
  size = "md",
  className = "",
}: PriceTagProps) {
  const discount = formatDiscount(pricePaise, mrpPaise);

  const priceSizes = {
    sm: "text-sm font-bold",
    md: "text-base font-bold",
    lg: "text-2xl font-extrabold",
  };

  const mrpSizes = {
    sm: "text-xs",
    md: "text-xs",
    lg: "text-sm",
  };

  return (
    <div className={`flex flex-wrap items-baseline gap-1.5 ${className}`}>
      <span className={`text-slate-900 tracking-tight ${priceSizes[size]}`}>
        {formatINR(pricePaise)}
      </span>

      {mrpPaise && mrpPaise > pricePaise && (
        <span
          className={`text-slate-400 line-through font-normal ${mrpSizes[size]}`}
          aria-label={`Original price ${formatINR(mrpPaise)}`}
        >
          {formatINR(mrpPaise)}
        </span>
      )}

      {discount && (
        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded tracking-wide">
          {discount}
        </span>
      )}
    </div>
  );
}
