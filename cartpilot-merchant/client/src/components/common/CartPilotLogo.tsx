import React from "react";

interface CartPilotLogoProps {
  className?: string;
  variant?: "full" | "icon" | "mark";
  theme?: "light" | "dark" | "monochrome";
  size?: "sm" | "md" | "lg" | "xl";
}

/**
 * Official Scalable Vector Logo for CartPilot.
 * Fuses an aerodynamic swift-winged shopping cart with an AI pilot navigation star.
 */
export function CartPilotLogo({
  className = "",
  variant = "full",
  theme = "light",
  size = "md",
}: CartPilotLogoProps) {
  const sizeMap = {
    sm: { icon: 24, font: "text-base", gap: "gap-2" },
    md: { icon: 34, font: "text-lg", gap: "gap-2.5" },
    lg: { icon: 44, font: "text-2xl", gap: "gap-3" },
    xl: { icon: 56, font: "text-3xl", gap: "gap-3.5" },
  };

  const { icon: iconSize, font: fontSize, gap } = sizeMap[size];

  // Brand Palette: Deep Forest Teal, Vibrant Mint, Warm Amber Gold
  const isDark = theme === "dark";

  const iconElement = (
    <svg
      width={iconSize}
      height={iconSize}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0 drop-shadow-xs"
    >
      <defs>
        <linearGradient id="cpTealGrad" x1="10" y1="10" x2="90" y2="90" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0f766e" />
          <stop offset="100%" stopColor="#042f2e" />
        </linearGradient>
        <linearGradient id="cpWingGrad" x1="20" y1="30" x2="85" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#14b8a6" />
          <stop offset="100%" stopColor="#10b981" />
        </linearGradient>
        <linearGradient id="cpGoldGrad" x1="60" y1="20" x2="85" y2="45" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fbbf24" />
          <stop offset="100%" stopColor="#f59e0b" />
        </linearGradient>
      </defs>

      {/* Squircle App Tile Background */}
      <rect
        x="2"
        y="2"
        width="96"
        height="96"
        rx="24"
        fill="url(#cpTealGrad)"
      />

      {/* Inner Subtle Glow */}
      <rect
        x="3"
        y="3"
        width="94"
        height="94"
        rx="23"
        stroke="rgba(255, 255, 255, 0.15)"
        strokeWidth="1.5"
      />

      {/* Aerodynamic Pilot Wing (Upper speed foil) */}
      <path
        d="M 28 35 L 76 25 C 80 24 83 28 80 31 L 62 45 L 36 45 Z"
        fill="url(#cpWingGrad)"
        opacity="0.95"
      />

      {/* Shopping Cart Body (Dynamic angled chassis) */}
      <path
        d="M 20 28 L 26 28 C 29 28 31 30 32 33 L 42 63 C 43 66 46 68 49 68 L 74 68 C 77 68 80 66 81 63 L 86 46 C 87 43 85 40 82 40 L 37 40"
        stroke="#ffffff"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Navigation Pilot Star (Golden Guidance Spark) */}
      <path
        d="M 58 48 Q 63 48 65 43 Q 67 48 72 48 Q 67 48 65 53 Q 63 48 58 48 Z"
        fill="url(#cpGoldGrad)"
      />

      {/* Kirana Dual Wheels with Inset Hubs */}
      <circle cx="48" cy="79" r="6" fill="#ffffff" />
      <circle cx="48" cy="79" r="2.5" fill="#0f766e" />

      <circle cx="75" cy="79" r="6" fill="#ffffff" />
      <circle cx="75" cy="79" r="2.5" fill="#0f766e" />
    </svg>
  );

  if (variant === "icon" || variant === "mark") {
    return <div className={`inline-flex items-center ${className}`}>{iconElement}</div>;
  }

  return (
    <div className={`inline-flex items-center ${gap} ${className}`}>
      {iconElement}
      <div className="flex items-baseline font-display font-black tracking-tight select-none">
        <span className={fontSize + (isDark ? " text-white" : " text-slate-900")}>
          Cart
        </span>
        <span className={fontSize + " text-teal-600 dark:text-teal-400 ml-0.5"}>
          Pilot
        </span>
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 ml-1 inline-block animate-pulse" />
      </div>
    </div>
  );
}

