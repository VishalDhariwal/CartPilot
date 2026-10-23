/**
 * CartPilot Platform API Client
 * Connects to the multi-store platform endpoints under /api/...
 */

import {
  getCustomerSession,
  getStaffSession,
  setCustomerSession,
  setStaffSession,
} from "@/lib/session";

/**
 * Which sign-in a request uses:
 *  - "staff":    store management APIs (/api/stores/..., /api/platform/...)
 *  - "customer": shopper APIs (/api/orders/..., assistant)
 *  - "none":     public APIs (marketplace browsing, login itself)
 * Never both: a shopper token is never sent to store APIs and vice versa.
 */
export type AuthScope = "staff" | "customer" | "none";

function defaultScope(path: string): AuthScope {
  if (path.startsWith("/api/stores") || path.startsWith("/api/platform")) return "staff";
  if (path.startsWith("/api/orders") || path.startsWith("/api/market/assistant")) return "customer";
  return "none";
}

/** Staff token (kept for older callers). */
export function getAuthToken(): string | null {
  return getStaffSession()?.token ?? null;
}

/** @deprecated sessions are set through the auth contexts; kept so old imports compile. */
export function setAuthToken(_token: string): void {}

export function clearAuthToken(): void {
  setStaffSession(null);
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { auth?: AuthScope } = {}
): Promise<T> {
  const { auth, ...fetchOptions } = options;
  const scope = auth ?? defaultScope(path);
  const token =
    scope === "staff" ? getStaffSession()?.token : scope === "customer" ? getCustomerSession()?.token : null;
  const headers = new Headers(fetchOptions.headers || {});

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...fetchOptions,
    headers,
  });

  // Expired or revoked sign-in: drop only the session that was used, so the user is asked to log in again.
  if (response.status === 401 && token) {
    if (scope === "staff") setStaffSession(null);
    if (scope === "customer") setCustomerSession(null);
  }

  if (!response.ok) {
    let errorData: any = {};
    try {
      errorData = await response.json();
    } catch {
      errorData = { error: { message: response.statusText } };
    }
    let errorMessage = "Request failed";
    if (errorData.error?.message && typeof errorData.error.message === "string") {
      errorMessage = errorData.error.message;
    } else if (typeof errorData.detail === "string") {
      errorMessage = errorData.detail;
    } else if (Array.isArray(errorData.detail)) {
      // Pydantic validation errors: [{loc: [...], msg: "..."}]
      errorMessage = errorData.detail
        .map((d: any) => {
          const field = Array.isArray(d.loc)
            ? d.loc.filter((p: any) => p !== "body").join(".")
            : "";
          return field ? `${field}: ${d.msg}` : d.msg || JSON.stringify(d);
        })
        .join("; ");
    } else if (errorData.detail && typeof errorData.detail === "object") {
      errorMessage = errorData.detail.msg || errorData.detail.message || JSON.stringify(errorData.detail);
    } else if (errorData.message && typeof errorData.message === "string") {
      errorMessage = errorData.message;
    }

    const err = new Error(errorMessage);
    (err as any).code = errorData.error?.code || errorData.code;
    (err as any).details = errorData.error?.details || errorData.detail;
    (err as any).status = response.status;
    throw err;
  }

  return response.json();
}

// ---------------------------------------------------------------------------
// Store & Tenancy APIs
// ---------------------------------------------------------------------------

export const platformApi = {
  // Auth
  async signup(data: any) {
    return apiRequest("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async login(data: any) {
    return apiRequest("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getMe() {
    return apiRequest("/api/auth/me", { auth: "staff" });
  },
  async getCustomerMe() {
    return apiRequest("/api/auth/me", { auth: "customer" });
  },
  async requestOtp(phone: string) {
    return apiRequest("/api/auth/otp/request", { method: "POST", body: JSON.stringify({ phone }) });
  },
  async verifyOtp(phone: string, code: string) {
    return apiRequest("/api/auth/otp/verify", { method: "POST", body: JSON.stringify({ phone, code }) });
  },
  async getStoreMembers(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/members`);
  },
  async addStoreMember(storeId: string, data: { email: string; name: string; phone?: string; role: "manager" | "staff" }) {
    return apiRequest(`/api/stores/${storeId}/members`, { method: "POST", body: JSON.stringify(data) });
  },
  async removeStoreMember(storeId: string, membershipId: string) {
    return apiRequest(`/api/stores/${storeId}/members/${membershipId}`, { method: "DELETE" });
  },

  // Stores
  async createStore(data: any) {
    return apiRequest("/api/stores", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getStore(storeId: string) {
    return apiRequest(`/api/stores/${storeId}`);
  },
  async updateStore(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },
  async goLive(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/go-live`, { method: "POST" });
  },
  async pauseStore(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/pause`, { method: "POST" });
  },
  async resumeStore(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/resume`, { method: "POST" });
  },

  // Catalog & Listings
  async getProducts(storeId: string, params: Record<string, any> = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/stores/${storeId}/products?${qs.toString()}`);
  },
  async updateProduct(storeId: string, productId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },
  async bulkListing(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/products/bulk-listing`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  // Catalog Import
  async uploadCsv(storeId: string, file: File) {
    const fd = new FormData();
    fd.append("file", file);
    return apiRequest(`/api/stores/${storeId}/import/csv`, {
      method: "POST",
      body: fd,
    });
  },
  async getImportJob(storeId: string, jobId: string) {
    return apiRequest(`/api/stores/${storeId}/import/jobs/${jobId}`);
  },
  async getImportRows(storeId: string, jobId: string, matchType?: string) {
    const qs = matchType ? `?match_type=${matchType}` : "";
    return apiRequest(`/api/stores/${storeId}/import/jobs/${jobId}/rows${qs}`);
  },
  async resolveImportRows(storeId: string, jobId: string, resolutions: any[]) {
    return apiRequest(`/api/stores/${storeId}/import/jobs/${jobId}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolutions }),
    });
  },
  async commitImport(storeId: string, jobId: string) {
    return apiRequest(`/api/stores/${storeId}/import/jobs/${jobId}/commit`, {
      method: "POST",
    });
  },

  // Inventory & Counts
  async getStock(storeId: string, params: Record<string, any> = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/stores/${storeId}/inventory/stock?${qs.toString()}`);
  },
  async getMovements(storeId: string, params: Record<string, any> = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/stores/${storeId}/inventory/movements?${qs.toString()}`);
  },
  async createAdjustment(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/inventory/adjustments`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async startCount(storeId: string, data: any = {}) {
    return apiRequest(`/api/stores/${storeId}/inventory/counts`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async saveCountLines(storeId: string, sessionId: string, lines: any[]) {
    return apiRequest(`/api/stores/${storeId}/inventory/counts/${sessionId}/lines`, {
      method: "POST",
      body: JSON.stringify({ lines }),
    });
  },
  async applyCount(storeId: string, sessionId: string) {
    return apiRequest(`/api/stores/${storeId}/inventory/counts/${sessionId}/apply`, {
      method: "POST",
    });
  },

  // POS
  async posLookup(storeId: string, params: { ean?: string; q?: string }) {
    const qs = new URLSearchParams();
    if (params.ean) qs.set("ean", params.ean);
    if (params.q) qs.set("q", params.q);
    return apiRequest(`/api/stores/${storeId}/pos/lookup?${qs.toString()}`);
  },
  async posGetTopItems(storeId: string, params?: { limit?: number; category_id?: string }) {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.category_id) qs.set("category_id", params.category_id);
    return apiRequest(`/api/stores/${storeId}/pos/top-items?${qs.toString()}`);
  },
  async posGetConfig(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/pos/config`);
  },
  async createPosSale(storeId: string, saleData: any) {
    return apiRequest(`/api/stores/${storeId}/pos/sales`, {
      method: "POST",
      body: JSON.stringify(saleData),
    });
  },
  async posQuote(storeId: string, body: { items: any[]; discount_paise?: number }) {
    return apiRequest(`/api/stores/${storeId}/pos/quote`, { method: "POST", body: JSON.stringify(body) });
  },
  async posListSales(storeId: string, params?: { limit?: number; needs_review?: boolean }) {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.needs_review !== undefined) qs.set("needs_review", String(params.needs_review));
    return apiRequest(`/api/stores/${storeId}/pos/sales?${qs.toString()}`);
  },
  async posReturn(storeId: string, saleId: string, body: any) {
    return apiRequest(`/api/stores/${storeId}/pos/sales/${saleId}/returns`, { method: "POST", body: JSON.stringify(body) });
  },
  async posMarkReviewed(storeId: string, saleId: string) {
    return apiRequest(`/api/stores/${storeId}/pos/sales/${saleId}/review`, { method: "POST" });
  },

  // Marketplace Public
  async getNearbyStores(params: { lat?: number; lng?: number; radius_km?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.lat !== undefined) qs.set("lat", String(params.lat));
    if (params.lng !== undefined) qs.set("lng", String(params.lng));
    if (params.radius_km !== undefined) qs.set("radius_km", String(params.radius_km));
    return apiRequest(`/api/market/stores?${qs.toString()}`);
  },
  async getStoreProfile(slug: string) {
    return apiRequest(`/api/market/stores/${slug}`);
  },
  async searchMarketplace(params: Record<string, any> = {}) {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return apiRequest(`/api/market/search?${qs.toString()}`);
  },
  async getProductDetails(productId: string, params: { lat?: number; lng?: number } = {}) {
    const qs = new URLSearchParams();
    if (params.lat !== undefined) qs.set("lat", String(params.lat));
    if (params.lng !== undefined) qs.set("lng", String(params.lng));
    return apiRequest(`/api/market/products/${productId}?${qs.toString()}`);
  },
  async getProductSubstitutes(productId: string, storeSlug: string) {
    return apiRequest(`/api/market/products/${productId}/substitutes?store=${storeSlug}`);
  },

  // Customer Orders
  async placeOrder(orderData: any) {
    return apiRequest("/api/orders", {
      method: "POST",
      body: JSON.stringify(orderData),
    });
  },
  async getCustomerOrders() {
    return apiRequest("/api/orders");
  },
  async getOrder(orderId: string) {
    return apiRequest(`/api/orders/${orderId}`);
  },
  async cancelCustomerOrder(orderId: string) {
    return apiRequest(`/api/orders/${orderId}/cancel`, {
      method: "POST",
    });
  },

  // Store Orders Board
  async getStoreOrders(storeId: string, status?: string) {
    const qs = status ? `?status=${status}` : "";
    return apiRequest(`/api/stores/${storeId}/orders${qs}`);
  },
  async transitionStoreOrder(storeId: string, orderId: string, data: { to_status: string; pickup_code?: string; note?: string }) {
    return apiRequest(`/api/stores/${storeId}/orders/${orderId}/transition`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  // Procurement
  async getSuppliers(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/procurement/suppliers`);
  },
  async createSupplier(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/procurement/suppliers`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getSupplierProducts(storeId: string, supplierId: string) {
    return apiRequest(`/api/stores/${storeId}/procurement/suppliers/${supplierId}/products`);
  },
  async mapSupplierProduct(storeId: string, supplierId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/procurement/suppliers/${supplierId}/products`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getPurchaseOrders(storeId: string, status?: string) {
    const qs = status ? `?status=${status}` : "";
    return apiRequest(`/api/stores/${storeId}/procurement/purchase-orders${qs}`);
  },
  async createPurchaseOrder(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/procurement/purchase-orders`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async issuePurchaseOrder(storeId: string, poId: string) {
    return apiRequest(`/api/stores/${storeId}/procurement/purchase-orders/${poId}/issue`, {
      method: "POST",
    });
  },
  async receiveGoods(storeId: string, poId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/procurement/purchase-orders/${poId}/receive`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getBatches(storeId: string, productId?: string) {
    const qs = productId ? `?product_id=${productId}` : "";
    return apiRequest(`/api/stores/${storeId}/procurement/batches${qs}`);
  },

  // Ops Agent
  async getOpsHealth(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/ops/health`);
  },
  async triggerOpsDetect(storeId: string, autoExecute: boolean = false) {
    return apiRequest(`/api/stores/${storeId}/ops/detect?auto_execute=${autoExecute}`, {
      method: "POST",
    });
  },
  async getOpsActions(storeId: string, status?: string) {
    const qs = status ? `?status=${status}` : "";
    return apiRequest(`/api/stores/${storeId}/ops/actions${qs}`);
  },
  async approveOpsAction(storeId: string, actionId: string) {
    return apiRequest(`/api/stores/${storeId}/ops/actions/${actionId}/approve`, {
      method: "POST",
    });
  },
  async rejectOpsAction(storeId: string, actionId: string, reason: string) {
    return apiRequest(`/api/stores/${storeId}/ops/actions/${actionId}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },
  async getOpsPolicy(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/ops/policy`);
  },
  async updateOpsPolicy(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/ops/policy`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },
};
