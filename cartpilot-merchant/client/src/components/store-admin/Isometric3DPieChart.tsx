import React, { useMemo } from "react";
import { rupees } from "@/lib/pricing";

export interface PieItem {
  name: string;
  gross_sales_paise?: number | null;
  gross_sales_rupees?: number | null;
  qty: number;
}

export const ISOMETRIC_PIE_COLORS = [
  { top: "#FBBF24", topEnd: "#F59E0B", side: "#D97706", inner: "#B45309" }, // Gold / Warm Amber (Image Hero)
  { top: "#475569", topEnd: "#334155", side: "#1E293B", inner: "#0F172A" }, // Slate / Dark Grey (Image Left)
  { top: "#FB7185", topEnd: "#F43F5E", side: "#E11D48", inner: "#BE123C" }, // Coral / Rose Pink (Image Front)
  { top: "#60A5FA", topEnd: "#3B82F6", side: "#2563EB", inner: "#1D4ED8" }, // Vibrant Blue
  { top: "#A78BFA", topEnd: "#8B5CF6", side: "#7C3AED", inner: "#6D28D9" }, // Soft Violet
];

interface Isometric3DPieChartProps {
  items: PieItem[];
  canSeeMoney: boolean;
  activeIndex: number | null;
  onHover: (index: number | null) => void;
}

function polarToCart(cx: number, cy: number, rx: number, ry: number, angle: number) {
  return {
    x: cx + rx * Math.cos(angle),
    y: cy + ry * Math.sin(angle),
  };
}

function getTopArcPath(cx: number, cy: number, rx: number, ry: number, startA: number, endA: number) {
  const span = endA - startA;
  if (span >= 2 * Math.PI - 0.001) {
    return `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
  }
  const p1 = polarToCart(cx, cy, rx, ry, startA);
  const p2 = polarToCart(cx, cy, rx, ry, endA);
  const largeArc = span > Math.PI ? 1 : 0;
  return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} A ${rx.toFixed(1)} ${ry.toFixed(1)} 0 ${largeArc} 1 ${p2.x.toFixed(1)} ${p2.y.toFixed(1)} Z`;
}

function getOuterWallPath(cx: number, cy: number, rx: number, ry: number, h: number, startA: number, endA: number) {
  const span = endA - startA;
  const steps = Math.max(10, Math.min(36, Math.floor(span * 16)));
  const pts: { x: number; y: number }[] = [];

  for (let s = 0; s <= steps; s++) {
    const t = startA + span * (s / steps);
    // In screen coordinates (y is down), sin(t) >= -0.05 is the front-facing half
    if (Math.sin(t) >= -0.05) {
      pts.push(polarToCart(cx, cy, rx, ry, t));
    }
  }

  if (pts.length < 2) return "";

  const d = [`M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`];
  for (let i = 1; i < pts.length; i++) {
    d.push(`L ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)}`);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    d.push(`L ${pts[i].x.toFixed(1)} ${(pts[i].y + h).toFixed(1)}`);
  }
  d.push("Z");
  return d.join(" ");
}

function getInnerWallPath(cx: number, cy: number, rx: number, ry: number, h: number, angle: number) {
  const p = polarToCart(cx, cy, rx, ry, angle);
  return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${p.x.toFixed(1)} ${(p.y + h).toFixed(1)} L ${cx.toFixed(1)} ${(cy + h).toFixed(1)} Z`;
}

export function Isometric3DPieChart({
  items,
  canSeeMoney,
  activeIndex,
  onHover,
}: Isometric3DPieChartProps) {
  // SVG dimensions & 3D cylinder parameters (80% coverage)
  const width = 360;
  const height = 230;
  const cx = 180;
  const cy = 100;
  const rx = 132;
  const ry = 66;
  const depth = 28;

  const totalMetric = useMemo(() => {
    return items.reduce((sum, it) => {
      const val = canSeeMoney ? Number(it.gross_sales_paise) || 0 : Number(it.qty) || 0;
      return sum + val;
    }, 0);
  }, [items, canSeeMoney]);

  // Compute angles for each slice (starting at -0.75 PI so largest slices face angled front-right)
  const sliceData = useMemo(() => {
    if (!items.length || totalMetric <= 0) return [];

    let currAngle = -Math.PI * 0.72;
    return items.map((it, idx) => {
      const val = canSeeMoney ? Number(it.gross_sales_paise) || 0 : Number(it.qty) || 0;
      const span = (val / totalMetric) * 2 * Math.PI;
      const startAngle = currAngle;
      const endAngle = currAngle + span;
      const midAngle = (startAngle + endAngle) / 2;
      currAngle = endAngle;

      return {
        item: it,
        index: idx,
        val,
        startAngle,
        endAngle,
        midAngle,
        color: ISOMETRIC_PIE_COLORS[idx % ISOMETRIC_PIE_COLORS.length],
      };
    });
  }, [items, totalMetric, canSeeMoney]);

  // Painter's order: draw back slices first, front slices last
  const sortedSlices = useMemo(() => {
    return [...sliceData].sort((a, b) => {
      // Draw hovered slice last so it always floats on top
      if (a.index === activeIndex) return 1;
      if (b.index === activeIndex) return -1;
      return Math.sin(a.midAngle) - Math.sin(b.midAngle);
    });
  }, [sliceData, activeIndex]);

  const hoveredSlice = activeIndex !== null ? sliceData.find((s) => s.index === activeIndex) : null;

  return (
    <div className="relative w-full max-w-[370px] h-[230px] flex items-center justify-center select-none">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-full overflow-visible drop-shadow-sm"
      >
        <defs>
          {/* Linear gradients for metallic/3D top surfaces */}
          {ISOMETRIC_PIE_COLORS.map((c, idx) => (
            <linearGradient
              key={`top-grad-${idx}`}
              id={`top-grad-${idx}`}
              x1="0%"
              y1="0%"
              x2="100%"
              y2="100%"
            >
              <stop offset="0%" stopColor={c.top} />
              <stop offset="100%" stopColor={c.topEnd} />
            </linearGradient>
          ))}

          {/* Soft ground shadow beneath the 3D cylinder */}
          <filter id="pieGroundShadow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="12" />
          </filter>

          {/* Elevated slice shadow */}
          <filter id="elevatedSliceShadow" x="-30%" y="-30%" width="160%" height="160%">
            <feDropShadow dx="0" dy="12" stdDeviation="8" floodColor="#0f172a" floodOpacity="0.28" />
          </filter>
        </defs>

        {/* Ambient base shadow on the ground */}
        <ellipse
          cx={cx}
          cy={cy + depth + 14}
          rx={rx * 0.94}
          ry={ry * 0.88}
          fill="rgba(15, 23, 42, 0.14)"
          filter="url(#pieGroundShadow)"
        />

        {/* 3D Pie Slices in Depth Order */}
        {sortedSlices.map((slice) => {
          const isElevated = slice.index === activeIndex;

          // 3D Isometric Elevation offset on hover
          const elevDist = isElevated ? 15 : 0;
          const dx = Math.cos(slice.midAngle) * elevDist;
          // In isometric, vertical movement is foreshortened and lifted up
          const dy = Math.sin(slice.midAngle) * elevDist * 0.55 - (isElevated ? 12 : 0);

          const cX = cx + dx;
          const cY = cy + dy;

          const topPath = getTopArcPath(cX, cY, rx, ry, slice.startAngle, slice.endAngle);
          const outerWallPath = getOuterWallPath(cX, cY, rx, ry, depth, slice.startAngle, slice.endAngle);

          // Visibility check for inner radial walls
          const showStartWall = Math.cos(slice.startAngle) > 0.02;
          const showEndWall = Math.cos(slice.endAngle) < -0.02;

          const startWallPath = showStartWall
            ? getInnerWallPath(cX, cY, rx, ry, depth, slice.startAngle)
            : "";
          const endWallPath = showEndWall
            ? getInnerWallPath(cX, cY, rx, ry, depth, slice.endAngle)
            : "";

          return (
            <g
              key={slice.index}
              className="cursor-pointer transition-transform duration-200"
              onMouseEnter={() => onHover(slice.index)}
              onMouseLeave={() => onHover(null)}
              filter={isElevated ? "url(#elevatedSliceShadow)" : undefined}
            >
              {/* Radial Start Wall (if visible to viewer) */}
              {startWallPath && (
                <path
                  d={startWallPath}
                  fill={slice.color.inner}
                  stroke={slice.color.inner}
                  strokeWidth={0.5}
                />
              )}

              {/* Radial End Wall (if visible to viewer) */}
              {endWallPath && (
                <path
                  d={endWallPath}
                  fill={slice.color.inner}
                  stroke={slice.color.inner}
                  strokeWidth={0.5}
                />
              )}

              {/* Cylindrical Outer Rim Wall */}
              {outerWallPath && (
                <path
                  d={outerWallPath}
                  fill={slice.color.side}
                  stroke={slice.color.side}
                  strokeWidth={0.5}
                />
              )}

              {/* Top Surface Face */}
              <path
                d={topPath}
                fill={`url(#top-grad-${slice.index % ISOMETRIC_PIE_COLORS.length})`}
                stroke={isElevated ? "#ffffff" : "rgba(255, 255, 255, 0.45)"}
                strokeWidth={isElevated ? 2 : 1}
                className="transition-all duration-150"
              />
            </g>
          );
        })}

        {/* 3D Callout Pointer Line & Dot for Hovered Slice */}
        {hoveredSlice && (() => {
          const elevDist = 15;
          const dx = Math.cos(hoveredSlice.midAngle) * elevDist;
          const dy = Math.sin(hoveredSlice.midAngle) * elevDist * 0.55 - 12;
          const cX = cx + dx;
          const cY = cy + dy;

          const anchor = polarToCart(cX, cY, rx * 0.65, ry * 0.65, hoveredSlice.midAngle);
          const isRight = Math.cos(hoveredSlice.midAngle) >= 0;

          // Connect directly to the callout details card edge
          // Card is at left-2 (x=8 to 170) if !isRight, or right-2 (x=190 to 352) if isRight
          const targetX = isRight ? 186 : 174;
          const targetY = 36;
          const elbowX = isRight
            ? Math.max(anchor.x + 12, targetX - 30)
            : Math.min(anchor.x - 12, targetX + 30);

          return (
            <g className="pointer-events-none animate-in fade-in duration-150">
              {/* Callout anchor dot on top face */}
              <circle
                cx={anchor.x}
                cy={anchor.y}
                r={3.5}
                fill="#ffffff"
                stroke={hoveredSlice.color.side}
                strokeWidth={2}
              />
              {/* Stepped leader line connecting slice to details card */}
              <polyline
                points={`${anchor.x.toFixed(1)},${anchor.y.toFixed(1)} ${elbowX.toFixed(1)},${targetY.toFixed(1)} ${targetX.toFixed(1)},${targetY.toFixed(1)}`}
                fill="none"
                stroke={hoveredSlice.color.side}
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray="2 2"
              />
              {/* Terminal target dot touching card */}
              <circle
                cx={targetX}
                cy={targetY}
                r={3.5}
                fill={hoveredSlice.color.side}
                stroke="#ffffff"
                strokeWidth={1.5}
              />
            </g>
          );
        })()}
      </svg>

      {/* Hover Floating Details Card - positioned on the side where the slice and arrow point */}
      {hoveredSlice && (() => {
        const isRight = Math.cos(hoveredSlice.midAngle) >= 0;
        return (
          <div
            className={`absolute top-2 ${
              isRight ? "right-2" : "left-2"
            } pointer-events-none z-20 bg-slate-900/95 backdrop-blur-sm text-white rounded-xl py-1.5 px-3 shadow-xl border border-slate-700/80 animate-in fade-in zoom-in-95 duration-100 max-w-[170px]`}
          >
            <p className="font-bold text-[11px] text-slate-100 truncate" title={hoveredSlice.item.name}>
              {hoveredSlice.item.name}
            </p>
            <div className="mt-0.5 space-y-0.5">
              {canSeeMoney && hoveredSlice.item.gross_sales_paise != null && (
                <p className="text-emerald-400 font-black text-xs">
                  {rupees(hoveredSlice.item.gross_sales_paise)}
                </p>
              )}
              <p className="text-slate-300 text-[10px] flex items-center justify-between gap-2">
                <span>{hoveredSlice.item.qty} units</span>
                <span className="text-amber-300 font-bold">
                  {totalMetric > 0 ? ((hoveredSlice.val / totalMetric) * 100).toFixed(0) : 0}%
                </span>
              </p>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

