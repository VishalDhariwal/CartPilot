/**
 * Same integer formulas as backend/core/pricing.py, so an offline bill shows exactly what the
 * server would have charged. Online, the counter always displays the server's quote instead.
 */

/** round_half_up(qty × price / priceUnitQty), all in integer paise. */
export function lineTotal(qty: number, pricePaise: number, priceUnitQty = 1): number {
  const q = Number(qty) || 0;
  const p = Number(pricePaise) || 0;
  const u = Number(priceUnitQty) || 1;
  if (q <= 0 || p <= 0) return 0;
  return Math.floor((q * p * 2 + u) / (2 * u));
}

/** Grams (or ml) a rupee amount buys: floor(amount × priceUnitQty / price). */
export function qtyFromAmount(amountPaise: number, pricePaise: number, priceUnitQty = 1): number {
  const a = Number(amountPaise) || 0;
  const p = Number(pricePaise) || 0;
  const u = Number(priceUnitQty) || 1;
  if (a <= 0 || p <= 0) return 0;
  return Math.floor((a * u) / p);
}

/** Line total for "₹50 ka atta": the asked amount when it's within 1 paise of the formula. */
export function amountLineTotal(amountPaise: number, pricePaise: number, priceUnitQty = 1): { qty: number; total: number } {
  const qty = qtyFromAmount(amountPaise, pricePaise, priceUnitQty);
  const formula = lineTotal(qty, pricePaise, priceUnitQty);
  return { qty, total: Math.abs(amountPaise - formula) <= 1 ? amountPaise : formula };
}

/** Nearest rupee, half up. */
export function roundToRupee(paise: number): number {
  const p = Number(paise) || 0;
  return p >= 0 ? Math.floor((p + 50) / 100) * 100 : -Math.floor((-p + 49) / 100) * 100;
}

/** "750 g", "1.25 kg", "2 L", "12 pcs" */
export function formatQty(qty: number, unit: string): string {
  const q = Number(qty) || 0;
  if (unit === "piece") return `${q} pc${q === 1 ? "" : "s"}`;
  const big = unit === "ml" ? "L" : "kg";
  const small = unit === "ml" ? "ml" : "g";
  if (Math.abs(q) < 1000) return `${q} ${small}`;
  const v = q / 1000;
  return `${Number.isInteger(v) ? v : v.toFixed(q % 100 === 0 ? 1 : 2)} ${big}`;
}

export const rupees = (paise: number | null | undefined): string => {
  const n = Number(paise);
  if (isNaN(n) || !isFinite(n)) return "₹0.00";
  const absPaise = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  const rs = absPaise / 100;

  if (rs >= 100000) {
    const lakhs = rs / 100000;
    const formatted = lakhs.toFixed(2).replace(/\.?0+$/, "");
    return `${sign}₹${formatted} L`;
  }

  return `${sign}₹${rs.toFixed(2)}`;
};
