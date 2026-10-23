/**
 * CartPilot Platform API Client
 * Connects to the multi-store platform endpoints under /api/...
 */

const TOKEN_KEY = "cartpilot_token";

export function getAuthToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearAuthToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getAuthToken();
  const headers = new Headers(options.headers || {});

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let errorData: any = {};
    try {
      errorData = await response.json();
    } catch {
      errorData = { error: { message: response.statusText } };
    }
    const err = new Error(
      errorData.error?.message || errorData.detail || "Request failed"
    );
    (err as any).code = errorData.error?.code;
    (err as any).details = errorData.error?.details;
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
    return apiRequest("/api/auth/me");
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
  async createPosSale(storeId: string, saleData: any) {
    return apiRequest(`/api/stores/${storeId}/pos/sales`, {
      method: "POST",
      body: JSON.stringify(saleData),
    });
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
};
