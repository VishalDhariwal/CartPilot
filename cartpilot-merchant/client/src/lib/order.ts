/**
 * Conventional Order ID formatter: <store_initials>_<9_digit_number>
 * Examples:
 *   Sharma Super Kirana -> ssk_989742514
 *   vishal store -> vs_969866546
 */

function crc32(str: string): number {
  let crc = -1;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i);
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
    }
  }
  return (crc ^ -1) >>> 0;
}

export function getStoreCode(storeNameOrSlug?: string | null): string {
  if (!storeNameOrSlug) return "ord";
  const words = storeNameOrSlug.replace(/[^a-zA-Z0-9]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "ord";
  if (words.length >= 2) {
    return words.map((w) => w[0].toLowerCase()).join("").slice(0, 4);
  }
  return words[0].slice(0, 3).toLowerCase();
}

export function formatOrderDisplayId(
  order?: {
    display_id?: string | null;
    short_code?: string | null;
    id?: string | null;
    store_name?: string | null;
    store_slug?: string | null;
  } | null,
  storeFallback?: string | null
): string {
  if (!order) return "";

  // If already in conventional format like ssk_123456789
  if (order.display_id && /^[a-z0-9]+_\d{9}$/.test(order.display_id)) {
    return order.display_id;
  }
  if (order.short_code && /^[a-z0-9]+_\d{9}$/.test(order.short_code)) {
    return order.short_code;
  }

  const rawStore = order.store_name || order.store_slug || storeFallback || "ord";
  const prefix = getStoreCode(rawStore);

  const rawId = order.id || order.display_id || order.short_code || "ord_00000000";
  const num = (crc32(rawId) % 900000000) + 100000000;

  return `${prefix}_${num}`;
}

export function formatPhoneDisplay(phone?: string | null): string {
  if (!phone) return "—";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return phone;
}
