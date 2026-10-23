import { apiRequest } from "@/lib/api/platform";
import type { CustomerOrder } from "./types";

export interface CreateOrderPayload {
  store_id: string;
  fulfillment_mode: "pickup" | "delivery";
  delivery_address?: string;
  contact_phone: string;
  notes?: string;
  lines: Array<{
    product_id: string;
    qty: number;
    price_paise: number;
  }>;
}

export async function listCustomerOrders(): Promise<{ orders: CustomerOrder[]; count: number }> {
  return apiRequest("/api/orders");
}

export async function getOrderDetails(orderId: string): Promise<CustomerOrder> {
  return apiRequest(`/api/orders/${orderId}`);
}

export async function createCheckoutOrder(
  payload: CreateOrderPayload,
  idempotencyKey?: string
): Promise<CustomerOrder> {
  const headers: Record<string, string> = {};
  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }

  return apiRequest("/api/orders", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

export async function cancelOrder(orderId: string): Promise<CustomerOrder> {
  return apiRequest(`/api/orders/${orderId}/cancel`, {
    method: "POST",
  });
}
