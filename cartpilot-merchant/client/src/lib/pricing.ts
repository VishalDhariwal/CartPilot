/**
 * Same integer formulas as backend/core/pricing.py, so an offline bill shows exactly what the
 * server would have charged. Online, the counter always displays the server's quote instead.
 */

/** round_half_up(qty × price / priceUnitQty), all in integer paise. */
export function lineTotal(qty: number, pricePaise: number, priceUnitQty = 1): number {
  if (qty <= 0 || pricePaise <= 0) return 0;
  return Math.floor((qty * pricePaise * 2 + priceUnitQty) / (2 * priceUnitQty));
}

/** Grams (or ml) a rupee amount buys: floor(amount × priceUnitQty / price). */
export function qtyFromAmount(amountPaise: number, pricePaise: number, priceUnitQty = 1): number {
  if (amountPaise <= 0 || pricePaise <= 0) return 0;
  return Math.floor((amountPaise * priceUnitQty) / pricePaise);
}

/** Line total for "₹50 ka atta": the asked amount when it's within 1 paise of the formula. */
export function amountLineTotal(amountPaise: number, pricePaise: number, priceUnitQty = 1): { qty: number; total: number } {
  const qty = qtyFromAmount(amountPaise, pricePaise, priceUnitQty);
  const formula = lineTotal(qty, pricePaise, priceUnitQty);
  return { qty, total: Math.abs(amountPaise - formula) <= 1 ? amountPaise : formula };
}

/** Nearest rupee, half up. */
export function roundToRupee(paise: number): number {
  return paise >= 0 ? Math.floor((paise + 50) / 100) * 100 : -Math.floor((-paise + 49) / 100) * 100;
}

/** "750 g", "1.25 kg", "2 L", "12 pcs" */
export function formatQty(qty: number, unit: string): string {
  if (unit === "piece") return `${qty} pc${qty === 1 ? "" : "s"}`;
  const big = unit === "ml" ? "L" : "kg";
  const small = unit === "ml" ? "ml" : "g";
  if (Math.abs(qty) < 1000) return `${qty} ${small}`;
  const v = qty / 1000;
  return `${Number.isInteger(v) ? v : v.toFixed(qty % 100 === 0 ? 1 : 2)} ${big}`;
}

export const rupees = (paise: number) => `₹${(paise / 100).toFixed(2)}`;
