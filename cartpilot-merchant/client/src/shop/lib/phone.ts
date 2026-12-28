/** Normalize an Indian 10-digit mobile number or international +number. */
export function normalizeCustomerPhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) return digits;
  return digits.length === 10 ? `+91${digits}` : digits;
}

export function isValidCustomerPhone(normalized: string): boolean {
  return /^\+?\d{10,14}$/.test(normalized);
}

/** Allow redirects only inside the web storefront (never external or /store-admin). */
export function safeShopRedirect(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/store-admin")) {
    return "/";
  }
  return value;
}
