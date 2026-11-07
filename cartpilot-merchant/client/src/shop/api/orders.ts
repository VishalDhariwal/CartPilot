import { apiRequest } from "@/lib/api/platform";
import type { CustomerOrder } from "./types";

// Mirrors backend CreateOrderRequest (backend/orders/routes_customer.py).
// No prices are sent: the server re-prices every line and computes fees and totals.
export interface CreateOrderPayload {
  store_slug?: string;
  store_id?: string;
  fulfillment: "pickup" | "delivery" | "reserve";
  payment_method?: "online" | "pay_at_store" | "cash" | "counter";
  items: Array<{ product_id: string; qty: number; pack_qty?: number }>;
  idempotency_key: string;
  phone?: string;
  name?: string;
  notes?: string;
  delivery_address?: { address: string; pincode?: string; lat: number; lng: number };
  slot_start?: string; // ISO 8601
  slot_end?: string;
}

export interface CreateOrderResponse {
  order: CustomerOrder & { total_paise: number; subtotal_paise: number; delivery_fee_paise: number };
  payment: null | {
    razorpay_order_id: string;
    amount_paise: number;
    currency: string;
    is_bypass: boolean;
    key_id?: string;
  };
  idempotent?: boolean;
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
): Promise<CreateOrderResponse> {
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

// Test/bypass payment mode only: server marks the order paid for its own computed total.
export async function confirmTestPayment(orderId: string): Promise<unknown> {
  return apiRequest(`/api/orders/${orderId}/test-pay`, { method: "POST" });
}

export async function cancelOrder(orderId: string): Promise<CustomerOrder> {
  return apiRequest(`/api/orders/${orderId}/cancel`, {
    method: "POST",
  });
}
