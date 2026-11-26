/**
 * Formatting helpers for Indian currency (paise -> ₹), quantities, and order IDs.
 */

export function formatRupees(paise?: number | null): string {
  if (paise == null || Number.isNaN(paise)) return '—';
  const rupees = paise / 100;
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatQty(qty: number, unit?: string | null): string {
  const u = (unit || 'pc').toLowerCase();
  if (u === 'piece' || u === 'pcs' || u === 'pc') {
    return `${qty} pc${qty === 1 ? '' : 's'}`;
  }
  if ((u === 'g' || u === 'ml') && Math.abs(qty) >= 1000) {
    const bigUnit = u === 'ml' ? 'L' : 'kg';
    const val = qty / 1000;
    const str = Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
    return `${str} ${bigUnit}`;
  }
  return `${qty} ${u}`;
}

export function formatTimeAgo(dateString: string): { label: string; minutes: number } {
  const diffMs = Date.now() - new Date(dateString).getTime();
  const diffMins = Math.max(0, Math.floor(diffMs / 60000));
  if (diffMins < 1) return { label: 'Just now', minutes: 0 };
  if (diffMins < 60) return { label: `${diffMins}m ago`, minutes: diffMins };
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return { label: `${diffHours}h ago`, minutes: diffMins };
  const diffDays = Math.floor(diffHours / 24);
  return { label: `${diffDays}d ago`, minutes: diffMins };
}

export function formatOrderDisplayId(order: { id: string; short_code?: string | null }, storeName?: string): string {
  if (order.short_code) return order.short_code;
  const prefix = (storeName || 'CP').replace(/[^a-zA-Z]/g, '').slice(0, 2).toUpperCase() || 'CP';
  return `${prefix}-${order.id.slice(-4).toUpperCase()}`;
}
