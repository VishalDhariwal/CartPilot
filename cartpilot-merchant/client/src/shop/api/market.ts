import { apiRequest } from "@/lib/api/platform";
import type {
  SearchResponse,
  StoreProfile,
  CategoryItem,
  AutocompleteSuggestion,
  ProductDetailsResponse,
  ListingCard,
} from "./types";

export interface SearchFilters {
  q?: string;
  category?: string;
  store?: string;
  brand?: string[];
  min_price_paise?: number;
  max_price_paise?: number;
  in_stock_only?: boolean;
  sort?: "relevance" | "price_asc" | "price_desc" | "distance" | "newest";
  page?: number;
  page_size?: number;
  lat?: number;
  lng?: number;
  radius_km?: number;
}

export async function searchCatalog(filters: SearchFilters = {}): Promise<SearchResponse> {
  const qs = new URLSearchParams();

  if (filters.q?.trim()) qs.set("q", filters.q.trim());
  if (filters.category?.trim()) qs.set("category", filters.category.trim());
  if (filters.store?.trim()) qs.set("store", filters.store.trim());
  if (filters.in_stock_only) qs.set("in_stock_only", "true");
  if (filters.sort) qs.set("sort", filters.sort);
  if (filters.page) qs.set("page", String(filters.page));
  if (filters.page_size) qs.set("page_size", String(filters.page_size));
  if (filters.min_price_paise !== undefined) qs.set("min_price_paise", String(filters.min_price_paise));
  if (filters.max_price_paise !== undefined) qs.set("max_price_paise", String(filters.max_price_paise));
  if (filters.lat !== undefined) qs.set("lat", String(filters.lat));
  if (filters.lng !== undefined) qs.set("lng", String(filters.lng));
  if (filters.radius_km !== undefined) qs.set("radius_km", String(filters.radius_km));

  if (filters.brand && filters.brand.length > 0) {
    filters.brand.forEach((b) => qs.append("brand", b));
  }

  return apiRequest(`/api/market/search?${qs.toString()}`);
}

export async function getNearbyStores(params: {
  q?: string;
  lat?: number;
  lng?: number;
  radius_km?: number;
} = {}): Promise<{ stores: StoreProfile[]; count: number }> {
  const qs = new URLSearchParams();
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.lat !== undefined) qs.set("lat", String(params.lat));
  if (params.lng !== undefined) qs.set("lng", String(params.lng));
  if (params.radius_km !== undefined) qs.set("radius_km", String(params.radius_km));

  return apiRequest(`/api/market/stores?${qs.toString()}`);
}

export async function getStoreProfile(slug: string): Promise<StoreProfile> {
  return apiRequest(`/api/market/stores/${slug}`);
}

export async function getCategories(params: {
  lat?: number;
  lng?: number;
  radius_km?: number;
  store?: string;
} = {}): Promise<{ categories: CategoryItem[]; count: number }> {
  const qs = new URLSearchParams();
  if (params.lat !== undefined) qs.set("lat", String(params.lat));
  if (params.lng !== undefined) qs.set("lng", String(params.lng));
  if (params.radius_km !== undefined) qs.set("radius_km", String(params.radius_km));
  if (params.store) qs.set("store", params.store);

  return apiRequest(`/api/market/categories?${qs.toString()}`);
}

export async function getAutocompleteSuggestions(
  q: string,
  params: { lat?: number; lng?: number; limit?: number } = {}
): Promise<{ suggestions: AutocompleteSuggestion[] }> {
  const qs = new URLSearchParams();
  qs.set("q", q);
  if (params.lat !== undefined) qs.set("lat", String(params.lat));
  if (params.lng !== undefined) qs.set("lng", String(params.lng));
  if (params.limit !== undefined) qs.set("limit", String(params.limit));

  return apiRequest(`/api/market/suggest?${qs.toString()}`);
}

export async function getProductDetails(
  productId: string,
  params: { lat?: number; lng?: number } = {}
): Promise<ProductDetailsResponse> {
  const qs = new URLSearchParams();
  if (params.lat !== undefined) qs.set("lat", String(params.lat));
  if (params.lng !== undefined) qs.set("lng", String(params.lng));

  return apiRequest(`/api/market/products/${productId}?${qs.toString()}`);
}

export async function getProductSubstitutes(
  productId: string,
  storeSlug: string
): Promise<{ substitutes: ListingCard[]; count: number }> {
  return apiRequest(`/api/market/products/${productId}/substitutes?store=${storeSlug}`);
}
