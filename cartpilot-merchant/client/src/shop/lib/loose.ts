import { formatQty, lineTotal } from "@/lib/pricing";

/** Loose goods (dal, chawal, atta…) are stored in grams/ml, priced per kg/L, sold online in fixed packs. */
export const isLoose = (unit?: string | null) => unit === "g" || unit === "ml";

export const perUnitLabel = (unit?: string | null) => (unit === "ml" ? "/L" : "/kg");

export function packOptionsOf(raw: unknown): number[] {
  let v: unknown = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(v)) return [];
  const out = new Set<number>();
  for (const o of v) {
    const n = Number(typeof o === "object" && o ? (o as any).qty_g ?? (o as any).qty ?? (o as any).grams : o);
    if (Number.isFinite(n) && n > 0) out.add(Math.round(n));
  }
  return Array.from(out).sort((a, b) => a - b);
}

/** Filters pack options by live stock (if known) so shoppers never see oversized packs. */
export function availablePacksFor(packOptions: unknown, availableQty?: number | null): number[] {
  const packs = packOptionsOf(packOptions);
  if (availableQty === null || availableQty === undefined) return packs;
  if (availableQty <= 0) return [];
  return packs.filter((p) => p <= availableQty);
}

/** Same formula the server uses for one pack: round_half_up(pack × rate / priceUnitQty). */
export const packPricePaise = (packQty: number, ratePaise: number, priceUnitQty = 1000) =>
  lineTotal(packQty, ratePaise, priceUnitQty);

export const packLabel = (packQty: number, unit?: string | null) => formatQty(packQty, unit === "ml" ? "ml" : "g");
