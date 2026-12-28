import { apiRequest } from '@/lib/api';

export interface CustomerUser {
  id: string;
  phone: string;
  name?: string | null;
  email?: string | null;
  default_address?: {
    id?: string;
    label?: string;
    line1?: string;
    address?: string;
    landmark?: string;
    city?: string;
    pincode?: string;
    lat?: number;
    lng?: number;
  } | null;
}

export interface ListingOffer {
  store_id: string;
  store_slug: string;
  store_name: string;
  price_paise: number;
  mrp_paise?: number;
  availability: 'in_stock' | 'few_left' | 'out_of_stock';
  available_qty?: number | null;
  distance_km?: number | null;
  unit?: string;
  price_unit_qty?: number;
  pack_options?: number[] | null;
}

export interface ListingCard {
  product_id: string;
  name: string;
  product_name?: string;
  brand?: string;
  category_id?: string;
  category_name?: string;
  image_url?: string;
  images?: string[];
  price_paise: number;
  mrp_paise?: number;
  availability: 'in_stock' | 'few_left' | 'out_of_stock';
  available_qty?: number | null;
  store_id: string;
  store_slug: string;
  store_name: string;
  distance_km?: number | null;
  offers?: ListingOffer[];
  unit?: string;
  price_unit_qty?: number;
  pack_options?: number[] | null;
}

export interface StoreProfile {
  id: string;
  slug: string;
  name: string;
  phone?: string;
  address?: string;
  lat?: number;
  lng?: number;
  is_open: boolean;
  hours_status?: string;
  distance_km?: number | null;
  fulfillment_modes?: string[];
  delivery_radius_km?: number | null;
  delivery_fee_paise?: number | null;
  min_order_paise?: number;
  rating_avg?: number | null;
  rating_count?: number;
  categories?: Array<{ category_id: string; category_name: string }>;
}

export interface CategoryItem {
  id: string;
  name: string;
  parent_id?: string | null;
  product_count: number;
}

export interface CustomerOrderLine {
  id?: string;
  product_id: string;
  product_name: string;
  qty: number;
  unit_price_paise: number;
  total_paise?: number;
  pack_qty?: number;
  pack_label?: string;
  unit?: string;
}

export interface CustomerOrder {
  id: string;
  display_id?: string;
  store_id: string;
  store_name?: string;
  store_slug?: string;
  status: string;
  payment_status?: string;
  fulfillment_mode?: 'pickup' | 'delivery' | 'reserve';
  fulfillment_type?: 'pickup' | 'delivery' | 'reserve';
  subtotal_paise?: number;
  delivery_fee_paise?: number;
  total_paise: number;
  delivery_address?: any;
  contact_phone?: string;
  pickup_code?: string;
  rating?: { stars: number; tags?: string[]; comment?: string } | null;
  lines: CustomerOrderLine[];
  items?: CustomerOrderLine[];
  created_at: string;
}

export interface SavedAddress {
  id: string;
  label: string;
  line1: string;
  landmark?: string;
  city: string;
  pincode: string;
  lat?: number;
  lng?: number;
  is_default: boolean;
}

export type AssistantBlock =
  | {
      type: 'products';
      title: string;
      items: ListingCard[];
    }
  | {
      type: 'basket';
      store_slug: string;
      store_name: string;
      lines: Array<{ product: ListingCard; qty: number }>;
      subtotal_paise: number;
    }
  | {
      type: 'choices';
      question: string;
      options: string[];
    };

export const shopperApi = {
  customerLogin(data: { phone: string; password: string; name?: string }) {
    return apiRequest<{ token: string; customer: CustomerUser }>('/api/auth/customer/login', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuth: true,
    });
  },

  customerSignup(data: { name: string; phone: string; password: string }) {
    return apiRequest<{ token: string; customer: CustomerUser }>('/api/auth/customer/signup', {
      method: 'POST',
      body: JSON.stringify(data),
      skipAuth: true,
    });
  },

  getMe() {
    return apiRequest<{ kind: string; customer: CustomerUser }>('/api/auth/me', {
      tokenKind: 'customer',
    });
  },

  customerLogout() {
    return apiRequest('/api/auth/customer/logout', {
      method: 'POST',
      tokenKind: 'customer',
    });
  },

  getNearbyStores(params: { q?: string; lat?: number; lng?: number; radius_km?: number } = {}) {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.lat !== undefined) sp.set('lat', String(params.lat));
    if (params.lng !== undefined) sp.set('lng', String(params.lng));
    if (params.radius_km !== undefined) sp.set('radius_km', String(params.radius_km));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<{ stores: StoreProfile[]; count: number }>(`/api/market/stores${qs}`, {
      skipAuth: true,
    });
  },

  getStoreProfile(slug: string) {
    return apiRequest<StoreProfile>(`/api/market/stores/${slug}`, { skipAuth: true });
  },

  getCategories(params: { lat?: number; lng?: number; radius_km?: number; store?: string } = {}) {
    const sp = new URLSearchParams();
    if (params.lat !== undefined) sp.set('lat', String(params.lat));
    if (params.lng !== undefined) sp.set('lng', String(params.lng));
    if (params.radius_km !== undefined) sp.set('radius_km', String(params.radius_km));
    if (params.store) sp.set('store', params.store);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<{ categories: CategoryItem[]; count: number }>(`/api/market/categories${qs}`, {
      skipAuth: true,
    });
  },

  searchCatalog(
    filters: {
      q?: string;
      category?: string;
      store?: string;
      in_stock_only?: boolean;
      sort?: 'relevance' | 'price_asc' | 'price_desc' | 'distance' | 'newest';
      page?: number;
      page_size?: number;
      lat?: number;
      lng?: number;
    } = {}
  ) {
    const sp = new URLSearchParams();
    if (filters.q?.trim()) sp.set('q', filters.q.trim());
    if (filters.category?.trim()) sp.set('category', filters.category.trim());
    if (filters.store?.trim()) sp.set('store', filters.store.trim());
    if (filters.in_stock_only) sp.set('in_stock_only', 'true');
    if (filters.sort) sp.set('sort', filters.sort);
    if (filters.page) sp.set('page', String(filters.page));
    if (filters.page_size) sp.set('page_size', String(filters.page_size));
    if (filters.lat !== undefined) sp.set('lat', String(filters.lat));
    if (filters.lng !== undefined) sp.set('lng', String(filters.lng));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<{
      items: ListingCard[];
      total: number;
      count: number;
      page: number;
      page_size: number;
      recipe?: {
        key: string;
        name: string;
        emoji?: string;
        description: string;
        ingredients: string[];
      } | null;
    }>(`/api/market/search${qs}`, { skipAuth: true });
  },

  getProductDetails(productId: string, params: { lat?: number; lng?: number } = {}) {
    const sp = new URLSearchParams();
    if (params.lat !== undefined) sp.set('lat', String(params.lat));
    if (params.lng !== undefined) sp.set('lng', String(params.lng));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return apiRequest<{
      product: {
        id: string;
        name: string;
        brand?: string;
        category_id?: string;
        unit?: string;
        price_unit_qty?: number;
        pack_size?: string;
        images?: string[];
      };
      offers: ListingOffer[];
      stores_count: number;
    }>(`/api/market/products/${productId}${qs}`, { skipAuth: true });
  },

  getProductSubstitutes(productId: string, storeSlug: string) {
    return apiRequest<{ substitutes: ListingCard[]; count: number }>(
      `/api/market/products/${productId}/substitutes?store=${encodeURIComponent(storeSlug)}`,
      { skipAuth: true }
    );
  },

  chatWithAssistant(payload: {
    message: string;
    history?: Array<{ role: string; content: string }>;
    store_slug?: string | null;
    lat?: number;
    lng?: number;
    cart?: { store_slug?: string; items: Array<{ product_id: string; qty: number }> };
  }) {
    return apiRequest<{ reply: string; blocks: AssistantBlock[] }>('/api/market/assistant/chat', {
      method: 'POST',
      tokenKind: 'customer',
      body: JSON.stringify(payload),
    });
  },

  listCustomerOrders() {
    return apiRequest<{ orders: CustomerOrder[]; count: number }>('/api/orders', {
      tokenKind: 'customer',
    });
  },

  getOrderDetails(orderId: string) {
    return apiRequest<CustomerOrder>(`/api/orders/${orderId}`, {
      tokenKind: 'customer',
    });
  },

  createCheckoutOrder(payload: {
    store_slug?: string;
    store_id?: string;
    fulfillment: 'pickup' | 'delivery' | 'reserve';
    payment_method?: 'online' | 'pay_at_store' | 'cash';
    items: Array<{ product_id: string; qty: number; pack_qty?: number }>;
    idempotency_key: string;
    phone?: string;
    name?: string;
    notes?: string;
    delivery_address?: { address: string; pincode?: string; lat: number; lng: number };
  }) {
    return apiRequest<{ order: CustomerOrder }>('/api/orders', {
      method: 'POST',
      tokenKind: 'customer',
      headers: { 'Idempotency-Key': payload.idempotency_key },
      body: JSON.stringify(payload),
    });
  },

  confirmTestPayment(orderId: string) {
    return apiRequest(`/api/orders/${orderId}/test-pay`, {
      method: 'POST',
      tokenKind: 'customer',
    });
  },

  cancelOrder(orderId: string) {
    return apiRequest<CustomerOrder>(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      tokenKind: 'customer',
    });
  },

  rateOrder(orderId: string, data: { stars: number; tags?: string[]; comment?: string }) {
    return apiRequest(`/api/orders/${orderId}/rating`, {
      method: 'POST',
      tokenKind: 'customer',
      body: JSON.stringify(data),
    });
  },

  reportOrderIssue(orderId: string, data: { kind: string; item_ids?: string[]; message: string }) {
    return apiRequest(`/api/orders/${orderId}/issues`, {
      method: 'POST',
      tokenKind: 'customer',
      body: JSON.stringify(data),
    });
  },

  getSavedAddresses() {
    return apiRequest<{ addresses: SavedAddress[] }>('/api/customers/me/addresses', {
      tokenKind: 'customer',
    });
  },

  addSavedAddress(data: {
    label: string;
    line1: string;
    landmark?: string;
    city: string;
    pincode: string;
    lat?: number;
    lng?: number;
    is_default?: boolean;
  }) {
    return apiRequest<{ address: SavedAddress }>('/api/customers/me/addresses', {
      method: 'POST',
      tokenKind: 'customer',
      body: JSON.stringify(data),
    });
  },

  deleteSavedAddress(addressId: string) {
    return apiRequest(`/api/customers/me/addresses/${addressId}`, {
      method: 'DELETE',
      tokenKind: 'customer',
    });
  },

  getCustomerRegulars() {
    return apiRequest<{ items: any[] }>('/api/customers/me/regulars', {
      tokenKind: 'customer',
    });
  },
};
