/**
 * Safely formats any address (string, JSON string, or object) into a human-readable string.
 * Prevents React Error #31 when rendering delivery_address objects in JSX.
 */
export function formatAddress(addr?: any): string {
  if (!addr) return "";
  if (typeof addr === "string") {
    const trimmed = addr.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === "object" && parsed !== null) {
          return formatAddress(parsed);
        }
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  if (typeof addr === "object") {
    const parts = [
      addr.line1,
      addr.line2,
      addr.landmark ? `Near ${addr.landmark.replace(/^near\s+/i, "")}` : null,
      addr.colony,
      addr.city,
      addr.state,
      addr.pincode
        ? String(addr.pincode).toUpperCase().startsWith("PIN")
          ? addr.pincode
          : `PIN ${addr.pincode}`
        : null,
    ].filter(Boolean);
    if (parts.length > 0) {
      return parts.join(", ");
    }
    return addr.address || addr.formatted_address || addr.name || "";
  }
  return String(addr);
}

/**
 * Extracts latitude and longitude from an order and its delivery_address object.
 */
export function getOrderCoordinates(order?: any): { lat: number | null; lng: number | null } {
  if (!order) return { lat: null, lng: null };
  const lat =
    order.delivery_lat ??
    (typeof order.delivery_address === "object" && order.delivery_address !== null
      ? order.delivery_address.lat
      : null);
  const lng =
    order.delivery_lng ??
    (typeof order.delivery_address === "object" && order.delivery_address !== null
      ? order.delivery_address.lng
      : null);
  return {
    lat: lat != null ? Number(lat) : null,
    lng: lng != null ? Number(lng) : null,
  };
}

