import { formatQty, formatRupees } from '@/lib/format';

export const formatINR = (paise?: number | null) =>
  paise == null || Number.isNaN(paise) ? '₹0' : formatRupees(paise);

export function formatDistance(km?: number | null): string {
  if (km === null || km === undefined) return '';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

export function formatDiscount(pricePaise: number, mrpPaise?: number | null): string | null {
  if (!mrpPaise || mrpPaise <= pricePaise) return null;
  const pct = Math.floor(((mrpPaise - pricePaise) / mrpPaise) * 100);
  return pct > 0 ? `${pct}% OFF` : null;
}

export function formatDate(dateStr?: string): string {
  if (!dateStr) return '';
  try {
    return new Date(dateStr).toLocaleDateString('en-IN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return dateStr;
  }
}

export const isLoose = (unit?: string | null) => unit === 'g' || unit === 'ml';

export const perUnitLabel = (unit?: string | null) => (unit === 'ml' ? '/L' : '/kg');

export function packOptionsOf(raw: unknown): number[] {
  let v: unknown = raw;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  const out = new Set<number>();
  for (const o of v) {
    const n = Number(
      typeof o === 'object' && o ? (o as any).qty_g ?? (o as any).qty ?? (o as any).grams : o
    );
    if (Number.isFinite(n) && n > 0) out.add(Math.round(n));
  }
  return Array.from(out).sort((a, b) => a - b);
}

export function availablePacksFor(packOptions: unknown, availableQty?: number | null): number[] {
  const packs = packOptionsOf(packOptions);
  if (availableQty === null || availableQty === undefined) return packs;
  if (availableQty <= 0) return [];
  return packs.filter((p) => p <= availableQty);
}

export function packPricePaise(packQty: number, ratePaise: number, priceUnitQty = 1000): number {
  return Math.round((packQty * ratePaise) / Math.max(1, priceUnitQty));
}

export function packLabel(packQty: number, unit?: string | null): string {
  return formatQty(packQty, unit === 'ml' ? 'ml' : 'g');
}

export function formatCustomerOrderId(order: {
  display_id?: string;
  id: string;
  store_name?: string;
}): string {
  if (order.display_id) return order.display_id;
  const short = (order.id || '').slice(-4).toUpperCase();
  const prefix =
    (order.store_name || 'CP')
      .replace(/[^a-zA-Z]/g, '')
      .slice(0, 3)
      .toUpperCase() || 'CP';
  return `${prefix}-${short}`;
}
