import React from "react";
import { Minus, Plus, Trash2 } from "lucide-react";

interface QtyStepperProps {
  qty: number;
  onChange: (newQty: number) => void;
  max?: number;
  size?: "sm" | "md" | "lg";
  className?: string;
  allowDelete?: boolean;
}

export function QtyStepper({
  qty,
  onChange,
  max = 20,
  size = "md",
  className = "",
  allowDelete = true,
}: QtyStepperProps) {
  const sizeClasses = {
    sm: "h-7 text-xs px-1",
    md: "h-8 text-sm px-1.5",
    lg: "h-10 text-base px-2",
  };

  const btnClasses = {
    sm: "w-6 h-6",
    md: "w-7 h-7",
    lg: "w-8 h-8",
  };

  const iconSizes = {
    sm: 13,
    md: 15,
    lg: 17,
  };

  const handleDecrement = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (qty > 0) {
      onChange(qty - 1);
    }
  };

  const handleIncrement = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (qty < max) {
      onChange(qty + 1);
    }
  };

  return (
    <div
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className={`inline-flex items-center justify-between bg-teal-50 border border-teal-600/30 text-teal-900 rounded-lg shadow-sm font-semibold select-none ${sizeClasses[size]} ${className}`}
      role="group"
      aria-label="Quantity selector"
    >
      <button
        type="button"
        onClick={handleDecrement}
        aria-label={qty === 1 && allowDelete ? "Remove item" : "Decrease quantity"}
        className={`flex items-center justify-center rounded-md transition-colors hover:bg-teal-600 hover:text-white text-teal-800 focus:outline-none focus:ring-1 focus:ring-teal-600 ${btnClasses[size]}`}
      >
        {qty === 1 && allowDelete ? (
          <Trash2 size={iconSizes[size]} className="stroke-2 text-rose-600 hover:text-white" />
        ) : (
          <Minus size={iconSizes[size]} className="stroke-2" />
        )}
      </button>

      <span className="min-w-[28px] text-center font-bold text-teal-950 px-1">
        {qty}
      </span>

      <button
        type="button"
        onClick={handleIncrement}
        disabled={qty >= max}
        aria-label="Increase quantity"
        className={`flex items-center justify-center rounded-md transition-colors hover:bg-teal-600 hover:text-white text-teal-800 focus:outline-none focus:ring-1 focus:ring-teal-600 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-teal-800 ${btnClasses[size]}`}
      >
        <Plus size={iconSizes[size]} className="stroke-2" />
      </button>
    </div>
  );
}
