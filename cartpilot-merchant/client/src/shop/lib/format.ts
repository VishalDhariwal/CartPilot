/**
 * Indian Rupee (INR) and e-commerce display formatters.
 */

export function formatINR(paise: number): string {
  if (isNaN(paise) || paise === null || paise === undefined) return "₹0";
  const rupees = paise / 100;
  
  // If exact whole rupees, display without decimal places
  const isWhole = rupees % 1 === 0;
  const formatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  });

  return formatter.format(rupees);
}

export function formatDistance(km?: number | null): string {
  if (km === null || km === undefined) return "";
  if (km < 1) {
    return `${Math.round(km * 1000)} m away`;
  }
  return `${km.toFixed(1)} km away`;
}

export function formatDiscount(pricePaise: number, mrpPaise?: number | null): string | null {
  if (!mrpPaise || mrpPaise <= pricePaise) return null;
  const pct = Math.floor(((mrpPaise - pricePaise) / mrpPaise) * 100);
  return pct > 0 ? `${pct}% OFF` : null;
}

export function formatDate(dateStr: string): string {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString("en-IN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return dateStr;
  }
}
