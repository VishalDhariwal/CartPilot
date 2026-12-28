import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { secureStorage } from './storage';

export type StoreRole = 'owner' | 'manager' | 'staff';

export interface StaffStore {
  id: string;
  name: string;
  slug: string;
  status: string;
  tenant_id: string;
  tenant_name?: string;
  role: StoreRole;
}

export interface StaffUser {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  is_platform_admin?: boolean;
  must_change_password?: boolean;
}

export interface OrderItemData {
  id?: string;
  product_id?: string;
  product_name?: string;
  name?: string;
  qty: number;
  unit?: string;
  pack_label?: string | null;
  price_paise?: number;
  unit_price_paise?: number;
  line_total_paise: number;
}

export interface StoreOrder {
  id: string;
  short_code?: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  fulfillment_type?: 'pickup' | 'delivery';
  fulfillment?: 'pickup' | 'delivery';
  status: string;
  total_paise: number;
  payment_status: string;
  payment_method?: string | null;
  delivery_address?: string | Record<string, any> | null;
  pickup_code?: string | null;
  created_at: string;
  items?: OrderItemData[];
}

export interface StockItem {
  product_id: string;
  name: string;
  brand?: string | null;
  ean?: string | null;
  unit?: string;
  category_name?: string | null;
  sku?: string | null;
  price_paise: number;
  online_price_paise?: number | null;
  mrp_paise?: number | null;
  listed?: boolean;
  active?: boolean;
  on_hand: number;
  reserved?: number;
}

export interface TodayDashboardData {
  store?: {
    id: string;
    name: string;
    online_paused?: boolean;
    online_paused_note?: string;
  };
  viewer?: {
    role?: string;
    can_see_money?: boolean;
    name?: string;
  };
  today?: {
    sales_paise?: number;
    online_paise?: number;
    bills?: number;
  };
  orders?: {
    waiting?: number;
    packing?: number;
    not_ready?: number;
    ready?: number;
    done_today?: number;
  };
  stock?: {
    low?: number;
    out?: number;
  };
  needs_you?: Array<{
    kind?: string;
    severity?: string;
    text?: string;
    button_text?: string;
  }>;
  running_out?: Array<{
    product_id: string;
    name: string;
    on_hand?: number;
    per_day?: number;
    days_left?: number;
    open_po_qty?: number;
    unit?: string;
    suggested_order_qty?: number;
  }>;
  approvals?: Array<{
    id: string;
    kind: string;
    title: string;
    subtitle?: string;
  }>;
  top_selling_today?: Array<{
    name: string;
    qty: number;
    gross_sales_paise?: number;
  }>;
  activity?: Array<{
    id: string;
    actor_name?: string;
    summary: string;
    amount_paise?: number | null;
    created_at: string;
  }>;
  yesterday_closed?: boolean;
}

type UnauthorizedHandler = () => void;
let onUnauthorizedHandler: UnauthorizedHandler | null = null;
let onCustomerUnauthorizedHandler: UnauthorizedHandler | null = null;

export function setOnUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  onUnauthorizedHandler = handler;
}

export function setOnCustomerUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  onCustomerUnauthorizedHandler = handler;
}

export function getDefaultApiUrl(): string {
  const envUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (envUrl) return envUrl.replace(/\/+$/, '');

  // In Expo Go on a physical phone, Expo exposes the Mac's LAN IP via hostUri (e.g. "10.12.3.34:8081").
  const hostUri =
    Constants.expoConfig?.hostUri ||
    (Constants as any).manifest2?.extra?.expoClient?.hostUri ||
    (Constants as any).manifest?.debuggerHost;
  if (typeof hostUri === 'string' && hostUri.includes(':')) {
    const host = hostUri.split(':')[0];
    if (host && host !== 'localhost' && host !== '127.0.0.1' && !host.endsWith('.exp.direct')) {
      return `http://${host}:8000`;
    }
  }

  return Platform.OS === 'android' ? 'http://10.0.2.2:8000' : 'http://localhost:8000';
}

export async function getEffectiveApiUrl(): Promise<string> {
  const saved = await secureStorage.getApiBaseUrl();
  if (saved && saved.trim()) return saved.trim().replace(/\/+$/, '');
  return getDefaultApiUrl();
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `cp-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { skipAuth?: boolean; tokenKind?: 'staff' | 'customer' } = {}
): Promise<T> {
  const { skipAuth, tokenKind = 'staff', ...fetchOptions } = options;
  const baseUrl = await getEffectiveApiUrl();
  const url = path.startsWith('http') ? path : `${baseUrl}${path}`;

  const headers = new Headers(fetchOptions.headers || {});
  if (!skipAuth) {
    const token =
      tokenKind === 'customer'
        ? await secureStorage.getCustomerToken()
        : await secureStorage.getToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  const method = (fetchOptions.method || 'GET').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !headers.has('Idempotency-Key')) {
    headers.set('Idempotency-Key', generateIdempotencyKey());
  }

  if (fetchOptions.body && !(fetchOptions.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...fetchOptions,
    headers,
  });

  if (response.status === 401 && !skipAuth) {
    if (tokenKind === 'customer') {
      await secureStorage.setCustomerToken(null);
      onCustomerUnauthorizedHandler?.();
    } else {
      await secureStorage.setToken(null);
      onUnauthorizedHandler?.();
    }
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const errData = await response.json();
      message =
        errData?.error?.message ||
        errData?.detail?.message ||
        (typeof errData?.detail === 'string' ? errData.detail : null) ||
        errData?.message ||
        message;
    } catch {
      if (response.statusText) message = response.statusText;
    }
    throw new Error(message);
  }

  const text = await response.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

export const merchantApi = {
  login(data: { email: string; password: string }) {
    return apiRequest<{ token: string; user: StaffUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuth: true,
    });
  },

  signup(data: {
    name: string;
    email: string;
    password: string;
    phone?: string;
    business_name: string;
    gstin?: string;
  }) {
    return apiRequest<{ token: string; user: StaffUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuth: true,
    });
  },

  getMe() {
    return apiRequest<{ kind: string; user: StaffUser; stores: StaffStore[] }>('/api/auth/me');
  },

  logout() {
    return apiRequest('/api/auth/logout', { method: 'POST' });
  },

  getToday(storeId: string, refresh = false) {
    const qs = refresh ? '?refresh=true' : '';
    return apiRequest<TodayDashboardData>(`/api/stores/${storeId}/today${qs}`);
  },

  pauseStore(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/pause`, { method: 'POST' });
  },

  resumeStore(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/resume`, { method: 'POST' });
  },

  getStoreOrders(
    storeId: string,
    params?: { status?: string; tab?: string; q?: string; search?: string; page?: number; limit?: number }
  ) {
    const sp = new URLSearchParams();
    if (params?.status) sp.set('status', params.status);
    if (params?.tab) sp.set('tab', params.tab);
    const query = params?.q ?? params?.search;
    if (query) sp.set('q', query);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<{ orders?: StoreOrder[]; count?: number; total?: number; page?: number; limit?: number } | StoreOrder[]>(
      `/api/stores/${storeId}/orders${qs}`
    );
  },

  transitionStoreOrder(
    storeId: string,
    orderId: string,
    data: { to_status: string; pickup_code?: string; note?: string; collected_mode?: string }
  ) {
    return apiRequest(`/api/stores/${storeId}/orders/${orderId}/transition`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getStockOverview(storeId: string, params?: { filter?: string; q?: string; page?: number; limit?: number }) {
    const sp = new URLSearchParams();
    if (params?.filter) sp.set('filter', params.filter);
    if (params?.q) sp.set('q', params.q);
    if (params?.page) sp.set('page', String(params.page));
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<{ items: StockItem[]; total: number; tiles?: Record<string, number> }>(
      `/api/stores/${storeId}/stock/overview${qs}`
    );
  },

  fixStock(storeId: string, data: { product_id: string; mode: 'counted' | 'remove'; qty: number; reason?: string }) {
    return apiRequest(`/api/stores/${storeId}/stock/fix`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getInboxSummary(storeId: string) {
    return apiRequest<{ waiting?: number; packing?: number; ready?: number }>(
      `/api/stores/${storeId}/orders/inbox-summary`
    );
  },

  getApprovals(storeId: string) {
    return apiRequest<{ approvals?: any[]; pending_count?: number }>(`/api/stores/${storeId}/approvals`);
  },

  decideApproval(storeId: string, id: string, decision: 'approved' | 'rejected') {
    return apiRequest(`/api/stores/${storeId}/approvals/requests/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
  },

  posLookup(storeId: string, params: { q?: string; ean?: string }) {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.ean) sp.set('ean', params.ean);
    return apiRequest<{ results?: any[]; items?: any[]; count?: number }>(`/api/stores/${storeId}/pos/lookup?${sp.toString()}`);
  },

  posGetConfig(storeId: string) {
    return apiRequest<{
      store_id: string;
      upi_vpa?: string | null;
      upi_qr_configured?: boolean;
      max_staff_discount_paise?: number;
      staff_can_override_price?: boolean;
      staff_can_return?: boolean;
    }>(`/api/stores/${storeId}/pos/config`);
  },

  visionGetStatus(storeId: string) {
    return apiRequest<{
      service_online: boolean;
      detector?: string;
      device?: string;
      enrolled_products_count: number;
      total_refs_count: number;
      by_product: Record<string, number>;
    }>(`/api/stores/${storeId}/pos/vision/status`);
  },

  visionEnrollProduct(
    storeId: string,
    productId: string,
    body: { images_b64: string[]; angle_tags?: string[] }
  ) {
    return apiRequest<{ ok: boolean; product_id: string; enrolled_count: number }>(
      `/api/stores/${storeId}/pos/vision/enroll/${productId}`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    );
  },

  visionScanCounter(storeId: string, body: { image_b64: string }) {
    return apiRequest<{
      scan_id: string;
      detector_backend?: string;
      latency_ms: number;
      detections: any[];
      matched_items: any[];
      doubtful_items: any[];
      unmatched_boxes: any[];
      summary: { total_boxes: number; high_count: number; doubt_count: number; unmatched_count: number };
    }>(`/api/stores/${storeId}/pos/vision-scan`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  visionSubmitFeedback(
    storeId: string,
    body: {
      scan_id?: string;
      corrections: Array<{
        box_id?: string;
        detected_product_id?: string;
        confirmed_product_id?: string;
        action: 'confirm' | 'swap' | 'assign' | 'remove';
        crop_b64?: string;
        save_crop_as_ref?: boolean;
      }>;
    }
  ) {
    return apiRequest(`/api/stores/${storeId}/pos/vision/feedback`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  posGetTopItems(storeId: string, limit = 20) {
    return apiRequest<{ items?: any[] } | any[]>(`/api/stores/${storeId}/pos/top-items?limit=${limit}`);
  },

  posQuote(storeId: string, body: { items: any[]; discount_paise?: number }) {
    return apiRequest<{ bill?: any; needs_review?: boolean; review_reason?: string[] }>(
      `/api/stores/${storeId}/pos/quote`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    );
  },

  createPosSale(storeId: string, saleData: any) {
    return apiRequest(`/api/stores/${storeId}/pos/sales`, {
      method: 'POST',
      body: JSON.stringify(saleData),
    });
  },

  posListSales(storeId: string, paramsOrLimit: number | { limit?: number; page?: number; needs_review?: boolean } = 30) {
    const opts = typeof paramsOrLimit === 'number' ? { limit: paramsOrLimit } : paramsOrLimit || {};
    const sp = new URLSearchParams();
    if (opts.limit) sp.set('limit', String(opts.limit));
    if (opts.page) sp.set('page', String(opts.page));
    if (opts.needs_review !== undefined) sp.set('needs_review', String(opts.needs_review));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<{ sales?: any[]; total?: number; page?: number; limit?: number; has_more?: boolean } | any[]>(
      `/api/stores/${storeId}/pos/sales${qs}`
    );
  },

  askCopilot(storeId: string, question: string, conversationId?: string) {
    return apiRequest<{
      answer?: string | { text?: string; big_value?: string };
      reply?: string;
      message?: string;
      conversation_id?: string;
      table?: { columns?: any[]; rows?: any[] };
      suggestions?: string[];
      how?: { plan?: string; row_count?: number; duration_ms?: number };
    }>(`/api/stores/${storeId}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question, conversation_id: conversationId }),
    });
  },

  getMoneySales(storeId: string, from?: string, to?: string) {
    const sp = new URLSearchParams();
    if (from) sp.set('from', from);
    if (to) sp.set('to', to);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<any>(`/api/stores/${storeId}/money/sales${qs}`);
  },

  getShoppingList(storeId: string) {
    return apiRequest<any>(`/api/stores/${storeId}/buying/shopping-list`);
  },

  getPurchaseOrders(storeId: string) {
    return apiRequest<any>(`/api/stores/${storeId}/procurement/purchase-orders`);
  },

  getStoreMembers(storeId: string) {
    return apiRequest<{ members?: any[] } | any[]>(`/api/stores/${storeId}/members`);
  },

  getStore(storeId: string) {
    return apiRequest<any>(`/api/stores/${storeId}`);
  },

  updateStore(storeId: string, data: Record<string, any>) {
    return apiRequest<any>(`/api/stores/${storeId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
};
