export interface ListingOffer {
  store_id: string;
  store_slug: string;
  store_name: string;
  price_paise: number;
  mrp_paise?: number;
  availability: "in_stock" | "few_left" | "out_of_stock";
  available_qty?: number | null;
  distance_km?: number | null;
  /** loose goods: price is per kg/L; sold online in these pack sizes (grams/ml) */
  unit?: string;
  price_unit_qty?: number;
  pack_options?: number[] | null;
}

export interface ListingCard {
  product_id: string;
  name: string;
  product_name: string;
  brand: string;
  category_id: string;
  category_name: string;
  image_url: string;
  price_paise: number;
  mrp_paise?: number;
  availability: "in_stock" | "few_left" | "out_of_stock";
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
  phone: string;
  address: string;
  lat?: number;
  lng?: number;
  is_open: boolean;
  hours_status?: string;
  distance_km?: number | null;
  fulfillment_modes: string[];
  delivery_radius_km: number | null;
  delivery_fee_paise: number | null; // null = store does not deliver; 0 = free delivery
  min_order_paise: number;
  rating_avg?: number | null;
  rating_count?: number;
  categories: Array<{ category_id: string; category_name: string }>;
}

export interface CategoryItem {
  id: string;
  name: string;
  parent_id?: string | null;
  product_count: number;
}

export interface FacetCategory {
  id: string;
  name: string;
  count: number;
}

export interface FacetBrand {
  name: string;
  count: number;
}

export interface SearchFacets {
  categories: FacetCategory[];
  brands: FacetBrand[];
  price: {
    min_paise: number;
    max_paise: number;
  };
}

export interface SearchResponse {
  items: ListingCard[];
  products?: ListingCard[];
  total: number;
  count: number;
  page: number;
  page_size: number;
  facets: SearchFacets;
  recipe?: {
    key: string;
    name: string;
    emoji?: string;
    description: string;
    ingredients: string[];
    search_terms: string[];
  } | null;
  is_recipe_search?: boolean;
}

export interface AutocompleteSuggestion {
  type: "product" | "brand" | "category" | "store" | "recipe";
  label: string;
  id_or_slug: string;
  recipe?: any;
}

export interface ProductDetailsResponse {
  product: {
    id: string;
    name: string;
    brand: string;
    category_id: string;
    unit?: string;
    pack_size?: string;
    images?: string[];
  };
  offers: ListingOffer[];
  stores_count: number;
}

export type AssistantBlock =
  | {
      type: "products";
      title: string;
      items: ListingCard[];
    }
  | {
      type: "basket";
      store_slug: string;
      store_name: string;
      lines: Array<{ product: ListingCard; qty: number }>;
      subtotal_paise: number;
    }
  | {
      type: "choices";
      question: string;
      options: string[];
    };

export interface AssistantChatResponse {
  reply: string;
  blocks: AssistantBlock[];
}

export interface CustomerOrderLine {
  id: string;
  product_id: string;
  product_name: string;
  qty: number;
  unit_price_paise: number;
  total_paise: number;
}

export interface CustomerOrder {
  id: string;
  display_id?: string;
  store_id: string;
  store_name?: string;
  store_slug?: string;
  status: "created" | "placed" | "accepted" | "packed" | "out_for_delivery" | "completed" | "cancelled";
  payment_status: "pending" | "paid" | "failed" | "refunded";
  fulfillment_mode: "pickup" | "delivery";
  subtotal_paise: number;
  delivery_fee_paise: number;
  total_paise: number;
  delivery_address?: string;
  contact_phone?: string;
  lines: CustomerOrderLine[];
  created_at: string;
}
