import React, { useMemo, useState } from 'react';
import { Dimensions, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Stop, Text as SvgText } from 'react-native-svg';
import { THEME } from '@/constants/theme';
import { formatRupees } from '@/lib/format';

const CHART_PALETTE = [
  '#0d9488',
  '#2563eb',
  '#7c3aed',
  '#f59e0b',
  '#e11d48',
  '#059669',
  '#0284c7',
];

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArcSlice(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const clampedEnd = Math.min(endAngle, startAngle + 359.9);
  const startOuter = polarToCartesian(cx, cy, outerR, clampedEnd);
  const endOuter = polarToCartesian(cx, cy, outerR, startAngle);
  const startInner = polarToCartesian(cx, cy, innerR, clampedEnd);
  const endInner = polarToCartesian(cx, cy, innerR, startAngle);
  const largeArcFlag = clampedEnd - startAngle <= 180 ? '0' : '1';

  return [
    'M',
    startOuter.x,
    startOuter.y,
    'A',
    outerR,
    outerR,
    0,
    largeArcFlag,
    0,
    endOuter.x,
    endOuter.y,
    'L',
    endInner.x,
    endInner.y,
    'A',
    innerR,
    innerR,
    0,
    largeArcFlag,
    1,
    startInner.x,
    startInner.y,
    'Z',
  ].join(' ');
}

/* ========================================================================= */
/* 1. Interactive Top Selling Donut/Pie Chart (Today Page)                   */
/* ========================================================================= */
interface TopSellingItem {
  name: string;
  qty: number;
  gross_sales_paise?: number;
}

export function TopSellingPieChart({
  items,
  canSeeMoney,
}: {
  items: TopSellingItem[];
  canSeeMoney: boolean;
}) {
  const [activeIndex, setActiveIndex] = useState<number>(0);

  const slices = useMemo(() => {
    const valid = items.slice(0, 7);
    const values = valid.map((it) => Math.max(1, it.gross_sales_paise ?? it.qty ?? 1));
    const total = values.reduce((s, v) => s + v, 0) || 1;
    let cursor = 0;
    return valid.map((it, idx) => {
      const val = values[idx];
      const sweep = (val / total) * 360;
      const start = cursor;
      const end = cursor + sweep;
      cursor = end;
      return {
        ...it,
        color: CHART_PALETTE[idx % CHART_PALETTE.length],
        start,
        end,
        pct: Math.round((val / total) * 100),
      };
    });
  }, [items]);

  const active = slices[activeIndex] || slices[0];
  const size = 210;
  const cx = size / 2;
  const cy = size / 2;

  return (
    <Animated.View entering={FadeIn.duration(400)} style={styles.pieWrap}>
      <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        <Svg width={size} height={size}>
          <G>
            {slices.map((slice, idx) => {
              const isSelected = idx === activeIndex;
              const outerR = isSelected ? 92 : 84;
              const innerR = 54;
              return (
                <Path
                  key={slice.name + idx}
                  d={describeArcSlice(cx, cy, outerR, innerR, slice.start, slice.end)}
                  fill={slice.color}
                  stroke="#ffffff"
                  strokeWidth={2}
                  onPress={() => setActiveIndex(idx)}
                />
              );
            })}
          </G>
        </Svg>

        {/* Center Callout */}
        {active ? (
          <View style={styles.pieCenter} pointerEvents="none">
            <Text style={styles.pieCenterPct}>{active.pct}%</Text>
            <Text style={styles.pieCenterName} numberOfLines={2}>
              {active.name}
            </Text>
            <Text style={styles.pieCenterVal}>
              {canSeeMoney && active.gross_sales_paise != null
                ? formatRupees(active.gross_sales_paise)
                : `${active.qty} sold`}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Compact Legend Chips */}
      <View style={styles.legendChips}>
        {slices.map((s, idx) => {
          const selected = idx === activeIndex;
          return (
            <Pressable
              key={s.name + idx}
              onPress={() => setActiveIndex(idx)}
              style={[styles.legendChip, selected && styles.legendChipActive]}
            >
              <View style={[styles.legendDot, { backgroundColor: s.color }]} />
              <Text
                style={[styles.legendChipText, selected && { color: '#ffffff' }]}
                numberOfLines={1}
              >
                {s.name.length > 14 ? `${s.name.slice(0, 12)}…` : s.name}
              </Text>
              {canSeeMoney && s.gross_sales_paise != null ? (
                <Text style={[styles.legendChipPrice, selected && { color: '#6ee7b7' }]}>
                  {formatRupees(s.gross_sales_paise)}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </Animated.View>
  );
}

/* ========================================================================= */
/* 2. Interactive Sales Trend Area / Line Chart (Sales Page)                 */
/* ========================================================================= */
export interface TrendPoint {
  label: string;
  fullLabel: string;
  netSales: number;
  bills: number;
}

export function SalesTrendChart({
  data,
  styleType = 'area',
}: {
  data: TrendPoint[];
  styleType?: 'area' | 'line';
}) {
  const screenWidth = Dimensions.get('window').width;
  const chartWidth = Math.max(260, screenWidth - 64);
  const chartHeight = 195;
  const padLeft = 44;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 26;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;

  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const { coords, maxVal, linePath, areaPath } = useMemo(() => {
    if (!data.length) {
      return { coords: [], maxVal: 100, linePath: '', areaPath: '' };
    }
    const maxV = Math.max(100, ...data.map((d) => d.netSales));
    const stepX = data.length > 1 ? plotW / (data.length - 1) : 0;

    const pts = data.map((d, idx) => {
      const x = data.length === 1 ? padLeft + plotW / 2 : padLeft + idx * stepX;
      const y = padTop + plotH - (d.netSales / maxV) * plotH;
      return { x, y, point: d };
    });

    // Smooth cubic bezier path
    let dLine = '';
    pts.forEach((p, idx) => {
      if (idx === 0) {
        dLine += `M ${p.x} ${p.y}`;
      } else {
        const prev = pts[idx - 1];
        const midX = (prev.x + p.x) / 2;
        dLine += ` C ${midX} ${prev.y}, ${midX} ${p.y}, ${p.x} ${p.y}`;
      }
    });

    const baseY = padTop + plotH;
    const dArea =
      pts.length > 0
        ? `${dLine} L ${pts[pts.length - 1].x} ${baseY} L ${pts[0].x} ${baseY} Z`
        : '';

    return { coords: pts, maxVal: maxV, linePath: dLine, areaPath: dArea };
  }, [data, plotW, plotH]);

  const activePoint =
    selectedIdx !== null && coords[selectedIdx]
      ? coords[selectedIdx]
      : coords[coords.length - 1];

  const formatYLabel = (val: number) => {
    if (val >= 1000) return `₹${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`;
    return `₹${Math.round(val)}`;
  };

  // Pick up to 5 evenly spaced X labels to avoid crowding
  const labelIndices = useMemo(() => {
    if (data.length <= 5) return data.map((_, i) => i);
    const step = Math.ceil((data.length - 1) / 4);
    const idxs: number[] = [];
    for (let i = 0; i < data.length; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== data.length - 1) idxs.push(data.length - 1);
    return idxs;
  }, [data]);

  return (
    <Animated.View entering={FadeIn.duration(380)} style={{ gap: 8 }}>
      {activePoint ? (
        <View style={styles.tooltipPill}>
          <Text style={styles.tooltipDate}>{activePoint.point.fullLabel}</Text>
          <Text style={styles.tooltipVal}>
            ₹{activePoint.point.netSales.toLocaleString('en-IN')} · {activePoint.point.bills} bills
          </Text>
        </View>
      ) : null}

      <Svg width={chartWidth} height={chartHeight}>
        <Defs>
          <LinearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor="#10b981" stopOpacity={0.35} />
            <Stop offset="100%" stopColor="#10b981" stopOpacity={0.02} />
          </LinearGradient>
        </Defs>

        {/* Horizontal grid lines + Y labels */}
        {[0, 0.5, 1].map((frac, idx) => {
          const y = padTop + plotH * (1 - frac);
          const val = maxVal * frac;
          return (
            <G key={idx}>
              <Line
                x1={padLeft}
                y1={y}
                x2={chartWidth - padRight}
                y2={y}
                stroke="#e2e8f0"
                strokeDasharray={frac === 0 ? undefined : '4,4'}
                strokeWidth={1}
              />
              <SvgText
                x={padLeft - 6}
                y={y + 4}
                fontSize={10}
                fill="#64748b"
                textAnchor="end"
              >
                {formatYLabel(val)}
              </SvgText>
            </G>
          );
        })}

        {/* Area Fill */}
        {styleType === 'area' && areaPath ? <Path d={areaPath} fill="url(#salesFill)" /> : null}

        {/* Line Stroke */}
        {linePath ? (
          <Path d={linePath} fill="none" stroke="#10b981" strokeWidth={2.5} />
        ) : null}

        {/* Interactive Data Points */}
        {coords.map((c, idx) => {
          const isActive =
            selectedIdx === idx || (selectedIdx === null && idx === coords.length - 1);
          return (
            <Circle
              key={idx}
              cx={c.x}
              cy={c.y}
              r={isActive ? 5.5 : 3.5}
              fill={isActive ? '#059669' : '#ffffff'}
              stroke="#10b981"
              strokeWidth={2}
              onPress={() => setSelectedIdx(idx)}
            />
          );
        })}

        {/* X Axis Labels */}
        {labelIndices.map((idx) => {
          const c = coords[idx];
          if (!c) return null;
          return (
            <SvgText
              key={idx}
              x={c.x}
              y={chartHeight - 6}
              fontSize={10}
              fill="#64748b"
              textAnchor="middle"
            >
              {c.point.label}
            </SvgText>
          );
        })}
      </Svg>
    </Animated.View>
  );
}

/* ========================================================================= */
/* 3. Top Items Horizontal Revenue Bar Chart (Sales Page)                    */
/* ========================================================================= */
export function TopItemsBarChart({
  items,
}: {
  items: Array<{ name: string; revenuePaise: number; qtyLabel: string }>;
}) {
  const maxRev = Math.max(1, ...items.map((i) => i.revenuePaise));

  return (
    <View style={{ gap: 12 }}>
      {items.slice(0, 8).map((item, idx) => {
        const pct = Math.max(6, Math.round((item.revenuePaise / maxRev) * 100));
        const color = CHART_PALETTE[idx % CHART_PALETTE.length];
        return (
          <View key={item.name + idx} style={{ gap: 5 }}>
            <View style={styles.barHeaderRow}>
              <Text style={styles.barName} numberOfLines={1}>
                {idx + 1}. {item.name}
              </Text>
              <Text style={styles.barAmt}>{formatRupees(item.revenuePaise)}</Text>
            </View>
            <View style={styles.barTrack}>
              <View style={[styles.barFill, { width: `${pct}%`, backgroundColor: color }]} />
            </View>
            <Text style={styles.barQty}>{item.qtyLabel}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  pieWrap: { alignItems: 'center', gap: 12 },
  pieCenter: {
    position: 'absolute',
    width: 96,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pieCenterPct: { fontSize: 16, fontWeight: '800', color: THEME.text },
  pieCenterName: {
    fontSize: 10.5,
    fontWeight: '600',
    color: THEME.textMuted,
    textAlign: 'center',
    marginTop: 1,
  },
  pieCenterVal: { fontSize: 12, fontWeight: '800', color: THEME.primary, marginTop: 2 },
  legendChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 6,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: THEME.borderSubtle,
    width: '100%',
  },
  legendChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
  },
  legendChipActive: { backgroundColor: THEME.text, borderColor: THEME.text },
  legendDot: { width: 7, height: 7, borderRadius: 4 },
  legendChipText: { fontSize: 11, fontWeight: '600', color: THEME.textSecondary },
  legendChipPrice: { fontSize: 10.5, fontWeight: '700', color: THEME.textMuted },
  tooltipPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: THEME.surfaceMuted,
    borderWidth: 1,
    borderColor: THEME.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  tooltipDate: { fontSize: 11.5, fontWeight: '700', color: THEME.textSecondary },
  tooltipVal: { fontSize: 12, fontWeight: '800', color: THEME.success },
  barHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  barName: { flex: 1, fontSize: 13, fontWeight: '700', color: THEME.text },
  barAmt: { fontSize: 13, fontWeight: '800', color: THEME.text },
  barTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: THEME.borderSubtle,
    overflow: 'hidden',
  },
  barFill: { height: '100%', borderRadius: 4 },
  barQty: { fontSize: 11, color: THEME.textMuted },
});
