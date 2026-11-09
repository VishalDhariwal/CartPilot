/**
 * Standard Order ID formatter: ODR-YYYYMMDD-XXXX
 * Example: ODR-20261108-0A1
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
  if (!storeNameOrSlug) return "ODR";
  const words = storeNameOrSlug.replace(/[^a-zA-Z0-9]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "ODR";
  if (words.length >= 2) {
    return words.map((w) => w[0].toUpperCase()).join("").slice(0, 4);
  }
  return words[0].slice(0, 3).toUpperCase();
}

export function formatOrderDisplayId(
  order?: {
    display_id?: string | null;
    short_code?: string | null;
    id?: string | null;
    created_at?: string | null;
    store_name?: string | null;
    store_slug?: string | null;
  } | null,
  storeFallback?: string | null
): string {
  if (!order) return "";

  // If already in ODR-YYYYMMDD-XXXX format
  if (order.display_id && /^ODR-\d{8}-[A-Z0-9]+$/i.test(order.display_id)) {
    return order.display_id.toUpperCase();
  }
  if (order.short_code && /^ODR-\d{8}-[A-Z0-9]+$/i.test(order.short_code)) {
    return order.short_code.toUpperCase();
  }

  // Derive date YYYYMMDD
  let dateStr = "";
  if (order.created_at) {
    const d = new Date(order.created_at);
    if (!isNaN(d.getTime())) {
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      const dd = String(d.getDate()).padStart(2, "0");
      dateStr = `${yyyy}${mm}${dd}`;
    }
  }
  if (!dateStr) {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    dateStr = `${yyyy}${mm}${dd}`;
  }

  const rawId = order.id || order.display_id || order.short_code || "ord_00000000";
  const code = (crc32(rawId) % 4096).toString(16).toUpperCase().padStart(3, "0");

  return `ODR-${dateStr}-${code}`;
}

export function formatPhoneDisplay(phone?: string | null): string {
  if (!phone) return "—";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return phone;
}
