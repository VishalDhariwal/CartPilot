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

  // Universal Idempotency: automatically attach a unique Idempotency-Key
  // on all mutating operations (POST, PUT, PATCH, DELETE) if not already explicitly provided.
  const reqMethod = (fetchOptions.method || "GET").toUpperCase();
  if (["POST", "PUT", "PATCH", "DELETE"].includes(reqMethod) && !headers.has("Idempotency-Key") && !headers.has("X-Idempotency-Key")) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      headers.set("Idempotency-Key", crypto.randomUUID());
    }
  }

  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (!headers.has("X-Requested-With")) {
    headers.set("X-Requested-With", "XMLHttpRequest");
  }

  const response = await fetch(path, {
    ...fetchOptions,
    credentials: fetchOptions.credentials ?? "include",
    headers,
  });

  // Expired or revoked sign-in: drop only the session that was used, so the user is asked to log in again.
  if (response.status === 401) {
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
  async logout() {
    return apiRequest("/api/auth/logout", { method: "POST", auth: "staff" });
  },
  async customerLogout() {
    return apiRequest("/api/auth/customer/logout", { method: "POST", auth: "customer" });
  },
  async customerLogin(data: { phone: string; password?: string; name?: string }) {
    return apiRequest("/api/auth/customer/login", { method: "POST", body: JSON.stringify(data) });
  },
  async customerSignup(data: { name: string; phone: string; password: string }) {
    return apiRequest("/api/auth/customer/signup", { method: "POST", body: JSON.stringify(data) });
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
  async createProduct(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/products`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async bulkListing(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/products/bulk-listing`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getProductMultilingualTags(storeId: string, productId: string) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}/multilingual-tags`);
  },
  async updateProductMultilingualTags(storeId: string, productId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}/multilingual-tags`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },
  async generateProductMultilingualTags(storeId: string, productId: string) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}/multilingual-tags/generate`, {
      method: "POST",
    });
  },

  // Catalog Import
  async uploadCsv(storeId: string, file: File) {
    const fd = new FormData();
    fd.append("file", file);
    const data: any = await apiRequest(`/api/stores/${storeId}/import/csv`, {
      method: "POST",
      body: fd,
    });
    if (!data.job && data.job_id) {
      data.job = {
        id: data.job_id,
        status: data.status,
        ...(data.summary || {}),
      };
    }
    return data;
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
  async getCategories(storeId?: string) {
    return apiRequest("/api/market/categories");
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
  async syncOfflineSales(storeId: string, bills: any[]) {
    return apiRequest(`/api/stores/${storeId}/pos/sync`, {
      method: "POST",
      body: JSON.stringify({ bills }),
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
  async posVisionStatus(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/pos/vision/status`);
  },
  async posVisionEnroll(storeId: string, productId: string, body: { images_b64: string[]; angle_tags?: string[] }) {
    return apiRequest(`/api/stores/${storeId}/pos/vision/enroll/${productId}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  async posVisionScan(storeId: string, body: { image_b64: string }) {
    return apiRequest(`/api/stores/${storeId}/pos/vision-scan`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },
  async posVisionFeedback(
    storeId: string,
    body: {
      scan_id?: string;
      corrections: Array<{
        box_id?: string;
        detected_product_id?: string;
        confirmed_product_id?: string;
        action: "confirm" | "swap" | "assign" | "remove";
        crop_b64?: string;
        save_crop_as_ref?: boolean;
      }>;
    }
  ) {
    return apiRequest(`/api/stores/${storeId}/pos/vision/feedback`, {
      method: "POST",
      body: JSON.stringify(body),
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
  async getStoreOrders(storeId: string, params?: { status?: string; tab?: string; search?: string; page?: number; limit?: number }) {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set("status", params.status);
    if (params?.tab) searchParams.set("tab", params.tab);
    if (params?.search) searchParams.set("search", params.search);
    if (params?.page) searchParams.set("page", String(params.page));
    if (params?.limit) searchParams.set("limit", String(params.limit));
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : "";
    return apiRequest(`/api/stores/${storeId}/orders${qs}`);
  },
  async transitionStoreOrder(
    storeId: string,
    orderId: string,
    data: { to_status: string; pickup_code?: string; note?: string; collected_mode?: string }
  ) {
    return apiRequest(`/api/stores/${storeId}/orders/${orderId}/transition`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async cancelStoreOrder(storeId: string, orderId: string, reason: string) {
    return apiRequest(`/api/stores/${storeId}/orders/${orderId}/transition`, {
      method: "POST",
      body: JSON.stringify({ to_status: "CANCELLED", note: reason }),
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

  // StoreApp Pages & Endpoints (Spec 11)
  async getInboxSummary(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/orders/inbox-summary`);
  },
  async getToday(storeId: string, refresh = false) {
    const qs = refresh ? "?refresh=true" : "";
    return apiRequest(`/api/stores/${storeId}/today${qs}`);
  },
  async getDayClose(storeId: string, date?: string) {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return apiRequest(`/api/stores/${storeId}/money/day-close${qs}`);
  },
  async submitDayClose(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/money/day-close`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async reopenDayClose(storeId: string, id: string) {
    return apiRequest(`/api/stores/${storeId}/money/day-close/${id}/reopen`, {
      method: "POST",
    });
  },
  async getDayCloses(storeId: string, from?: string, to?: string) {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return apiRequest(`/api/stores/${storeId}/money/day-closes${qs}`);
  },
  async getMoneySales(storeId: string, from?: string, to?: string) {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return apiRequest(`/api/stores/${storeId}/money/sales${qs}`);
  },
  async getMoneyProfit(storeId: string, from?: string, to?: string) {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return apiRequest(`/api/stores/${storeId}/money/profit${qs}`);
  },
  async getExpenses(storeId: string, month?: string) {
    const qs = month ? `?month=${encodeURIComponent(month)}` : "";
    return apiRequest(`/api/stores/${storeId}/money/expenses${qs}`);
  },
  async createExpense(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/money/expenses`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async deleteExpense(storeId: string, id: string) {
    return apiRequest(`/api/stores/${storeId}/money/expenses/${id}`, {
      method: "DELETE",
    });
  },
  async getSupplierDues(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/money/supplier-dues`);
  },
  async createSupplierPayment(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/money/supplier-payments`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getSupplierPayments(storeId: string, supplierId?: string) {
    const qs = supplierId ? `?supplier_id=${encodeURIComponent(supplierId)}` : "";
    return apiRequest(`/api/stores/${storeId}/money/supplier-payments${qs}`);
  },
  async getMoneyReturns(storeId: string, from?: string, to?: string) {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return apiRequest(`/api/stores/${storeId}/money/returns${qs}`);
  },
  async getGst(storeId: string, month: string) {
    return apiRequest(`/api/stores/${storeId}/money/gst?month=${encodeURIComponent(month)}`);
  },
  async getStockOverview(storeId: string, params: Record<string, any> = {}) {
    const searchParams = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") {
        searchParams.set(k, String(v));
      }
    }
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : "";
    return apiRequest(`/api/stores/${storeId}/stock/overview${qs}`);
  },
  async fixStock(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/stock/fix`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async bulkPriceChange(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/stock/bulk-price`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getStockMovements(storeId: string, productId: string) {
    return apiRequest(`/api/stores/${storeId}/stock/movements/${productId}`);
  },
  async getStockBatches(storeId: string, productId: string) {
    return apiRequest(`/api/stores/${storeId}/stock/batches/${productId}`);
  },
  async getShoppingList(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/buying/shopping-list`);
  },
  async getBuyingDeliveries(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/buying/deliveries`);
  },
  async getBuyingSuppliersSummary(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/buying/suppliers-summary`);
  },
  async getApprovals(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/approvals`);
  },
  async createApprovalRequest(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/approvals/requests`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getApprovalRequest(storeId: string, id: string) {
    return apiRequest(`/api/stores/${storeId}/approvals/requests/${id}`);
  },
  async decideApproval(storeId: string, id: string, decision: string, note?: string) {
    return apiRequest(`/api/stores/${storeId}/approvals/requests/${id}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision, note }),
    });
  },
  async getActivity(storeId: string, params: Record<string, any> = {}) {
    const searchParams = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") {
        searchParams.set(k, String(v));
      }
    }
    const qs = searchParams.toString() ? `?${searchParams.toString()}` : "";
    return apiRequest(`/api/stores/${storeId}/staff/activity${qs}`);
  },
  async getStaffToday(storeId: string, date?: string) {
    const qs = date ? `?date=${encodeURIComponent(date)}` : "";
    return apiRequest(`/api/stores/${storeId}/staff/today${qs}`);
  },
  async askKirana(storeId: string, q: string) {
    return apiRequest(`/api/stores/${storeId}/ask`, {
      method: "POST",
      body: JSON.stringify({ q }),
    });
  },

  // Ask CartPilot Copilot (Spec 14 §8)
  async askCopilot(storeId: string, question: string, conversationId?: string) {
    return apiRequest(`/api/stores/${storeId}/ask`, {
      method: "POST",
      body: JSON.stringify({ question, conversation_id: conversationId }),
    });
  },
  async getCopilotConversations(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/ask/conversations`);
  },
  async getCopilotConversationMessages(storeId: string, conversationId: string) {
    return apiRequest(`/api/stores/${storeId}/ask/conversations/${conversationId}`);
  },
  async deleteCopilotConversation(storeId: string, conversationId: string) {
    return apiRequest(`/api/stores/${storeId}/ask/conversations/${conversationId}`, {
      method: "DELETE",
    });
  },
  async clearAllCopilotConversations(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/ask/conversations`, {
      method: "DELETE",
    });
  },
  async submitCopilotFeedback(storeId: string, messageId: string, helpful: boolean, note?: string) {
    return apiRequest(`/api/stores/${storeId}/ask/messages/${messageId}/feedback`, {
      method: "POST",
      body: JSON.stringify({ helpful, note }),
    });
  },
  async getCopilotSchema(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/ask/schema`);
  },
  async getCopilotStatus(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/ask/status`);
  },
  async setCopilotConsent(storeId: string, enabled: boolean) {
    return apiRequest(`/api/stores/${storeId}/ask/consent`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    });
  },
  async approveCopilotPriceChange(
    storeId: string,
    data: { product_id: string; new_price_paise: number; conversation_id?: string }
  ) {
    return apiRequest(`/api/stores/${storeId}/ask/actions/approve-price-change`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async approveCopilotPurchaseOrder(
    storeId: string,
    data: {
      supplier_id: string;
      items: { product_id: string; order_qty: number; unit_cost_paise: number }[];
      notes?: string;
      conversation_id?: string;
    }
  ) {
    return apiRequest(`/api/stores/${storeId}/ask/actions/approve-purchase-order`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  // Products Add / Lookup / Archive / Restore (Spec 13 §1 & §2)
  async lookupProducts(storeId: string, params: { ean?: string; q?: string }) {
    const qs = new URLSearchParams();
    if (params.ean) qs.set("ean", params.ean);
    if (params.q) qs.set("q", params.q);
    return apiRequest(`/api/stores/${storeId}/products/lookup?${qs.toString()}`);
  },
  async addProduct(storeId: string, data: any) {
    return apiRequest(`/api/stores/${storeId}/products`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async archiveProduct(storeId: string, productId: string) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}/archive`, {
      method: "POST",
    });
  },
  async restoreProduct(storeId: string, productId: string) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}/restore`, {
      method: "POST",
    });
  },

  // Ratings & Reviews (Spec 13 §3)
  async getRatings(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/ratings`);
  },
  async replyRating(storeId: string, orderId: string, reply: string) {
    return apiRequest(`/api/stores/${storeId}/ratings/${orderId}/reply`, {
      method: "POST",
      body: JSON.stringify({ reply }),
    });
  },
  async getStorePublicRatings(slug: string, page = 1) {
    return apiRequest(`/api/market/stores/${slug}/ratings?page=${page}`);
  },
  async rateOrder(orderId: string, data: { stars: number; tags?: string[]; comment?: string }) {
    return apiRequest(`/api/orders/${orderId}/rating`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  // Problems & Issues (Spec 13 §4)
  async getStoreIssues(storeId: string, status?: string) {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    return apiRequest(`/api/stores/${storeId}/issues${qs}`);
  },
  async updateIssue(storeId: string, issueId: string, data: { status: string; resolution?: string; store_note?: string }) {
    return apiRequest(`/api/stores/${storeId}/issues/${issueId}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async reportOrderIssue(orderId: string, data: { kind: string; item_ids?: string[]; message?: string }) {
    return apiRequest(`/api/orders/${orderId}/issues`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getOrderIssues(orderId: string) {
    return apiRequest(`/api/orders/${orderId}/issues`);
  },

  // Staff additions (Spec 13 §8)
  async updateMemberRole(storeId: string, membershipId: string, role: string) {
    return apiRequest(`/api/stores/${storeId}/members/${membershipId}`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    });
  },
  async resetMemberPassword(storeId: string, membershipId: string) {
    return apiRequest(`/api/stores/${storeId}/members/${membershipId}/reset-password`, {
      method: "POST",
    });
  },
  async logoutMemberDevices(storeId: string, membershipId: string) {
    return apiRequest(`/api/stores/${storeId}/members/${membershipId}/logout-all`, {
      method: "POST",
    });
  },
  async changePassword(data: { current_password: string; new_password: string }) {
    return apiRequest("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async logoutAllDevices() {
    return apiRequest("/api/auth/logout-all", {
      method: "POST",
    });
  },

  // Web Push (Spec 13 §7)
  async getVapidPublicKey() {
    return apiRequest("/api/push/vapid-public-key");
  },
  async subscribePush(storeId: string, data: { endpoint: string; p256dh: string; auth: string; user_agent?: string }) {
    return apiRequest(`/api/stores/${storeId}/push/subscribe`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async unsubscribePush(storeId: string, endpoint: string) {
    return apiRequest(`/api/stores/${storeId}/push/subscribe`, {
      method: "DELETE",
      body: JSON.stringify({ endpoint }),
    });
  },

  // Saved Addresses (Spec 13 §10.2)
  async getSavedAddresses() {
    return apiRequest("/api/customers/me/addresses");
  },
  async addSavedAddress(data: any) {
    return apiRequest("/api/customers/me/addresses", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async updateSavedAddress(addressId: string, data: any) {
    return apiRequest(`/api/customers/me/addresses/${addressId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },
  async deleteSavedAddress(addressId: string) {
    return apiRequest(`/api/customers/me/addresses/${addressId}`, {
      method: "DELETE",
    });
  },

  // Customer Account Deletion (Spec 13 §10.4)
  async deleteCustomerAccount() {
    return apiRequest("/api/customers/me", {
      method: "DELETE",
    });
  },

  // Customer Regulars (Spec 13 §10.1)
  async getCustomerRegulars() {
    return apiRequest("/api/customers/me/regulars");
  },

  // Supplier Returns (Spec 13 §10.6)
  async recordSupplierReturn(storeId: string, supplierId: string, data: { items: any[]; note?: string }) {
    return apiRequest(`/api/stores/${storeId}/buying/suppliers/${supplierId}/returns`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  // SKU Management (Spec 15 §B)
  async getProductSku(storeId: string, productId: string) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}/sku`);
  },
  async updateProductSku(storeId: string, productId: string, data: { sku: string; reason?: string }) {
    return apiRequest(`/api/stores/${storeId}/products/${productId}/sku`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },
  async moveProductFamily(storeId: string, data: { product_id: string; target_family_id: string }) {
    return apiRequest(`/api/stores/${storeId}/sku/move-family`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async getSkuCategories(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/sku-categories`);
  },
  async upsertSkuCategory(storeId: string, data: { category_code: string; label: string }) {
    return apiRequest(`/api/stores/${storeId}/sku-categories`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },
  async regenerateMissingSkus(storeId: string) {
    return apiRequest(`/api/stores/${storeId}/sku/regenerate-missing`, {
      method: "POST",
    });
  },
};

