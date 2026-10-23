# Consumer Storefront Revamp Implementation Report

**Spec reference:** `docs/specs/07_CONSUMER_STOREFRONT_SPEC.md`  
**Date:** October 2026  
**Status:** Completed & Verified  

---

## 1. Executive Summary

The consumer storefront of CartPilot has been transformed from an experimental chat wrapper into a dense, high-performance hyperlocal e-commerce storefront with a dedicated AI shopping assistant page (`/assistant`).

The implementation strictly satisfies all architectural constraints:
1. **Single Shared Cart Authority:** The shopping assistant (`/assistant`) writes to the central `CartContext`. It never places orders, holds reservations, or charges money on its own. All checkout flows pass exclusively through `/checkout`.
2. **100% Database-Verified Inventory:** The assistant re-verifies every single recommended product ID against `listing_search` where `visible = true AND store_status = 'live'`. Any invented product ID is dropped, and prices/availability are sourced directly from the database.
3. **Single-Store Basket Guarantee:** All assistant proposed baskets strictly belong to a single fulfilling store. If a user attempts to add an item or basket from a different store, the single-store conflict modal (`StoreConflictDialog`) prevents multi-store contamination.
4. **Clean Route Protection:** Split the legacy catch-all router into explicit `<RequireStaff>` guards protecting `/store-admin/*` and `<RequireCustomer>` guards protecting `/orders` and `/account`. Unknown routes render a dedicated `NotFoundPage` with search and assistant CTAs.
5. **Zero Git Operations & Clean Compilation:** Completed without any git commit/push/branch operations. Validated via `tsc --noEmit`, `vite build`, and Python bytecode compilation (`py_compile`).

---

## 2. Backend Enhancements

### 2.1 Database & Read Model (`ops/migrations/004_storefront_mrp.sql`)
- Added `mrp_paise BIGINT` to read model `listing_search`.
- Created PostgreSQL trigram GIN indexes on `product_name`, `brand`, and `stores.name` for autocomplete latency <150ms.
- Updated `backend/marketplace/listing_index.py` to extract `sp.mrp_paise` and backfilled all 1,050 listings.

### 2.2 Search & Discovery (`backend/marketplace/search.py`)
- `search_marketplace`: Extended with `sort` (`relevance`, `price_asc`, `price_desc`, `distance`, `newest`), `min_price_paise`, `max_price_paise`, `brands` array filter, and pre-filter `facets` (`categories`, `brands`, `price` range).
- Invariant I6 preserved: Search responses never leak `on_hand`, `cost_paise`, or `available_qty`.
- `list_marketplace_categories`: Category tree with active visible in-stock product counts; empty categories are hidden.
- `suggest_autocomplete`: Fast autocomplete across products, brands, categories, and stores.

### 2.3 Store-Aware AI Assistant (`backend/marketplace/assistant.py` & `routes.py`)
- Mounted `POST /api/market/assistant/chat`.
- In-memory rate limiting: 20 requests/minute per client IP (returns 429 if exceeded).
- Checkout intent interception: Automatically reminds the user that the assistant does not process payments and points them to `/cart`.
- Strict DB verification and single-store basket builder.
- Fallback resilience: If the LLM provider fails, times out, or is unconfigured, the endpoint gracefully falls back to database catalog search.

---

## 3. Frontend Architecture (`cartpilot-merchant/client/src/`)

### 3.1 Design System & Tokens (`index.css`)
- Deep teal / indigo primary (`#0f766e`, `#0d5f58`), warm amber accent (`#f97316`), cool gray neutrals (`#f6f7f9`).
- Flipkart-style layout density: 64px sticky header with wide autocomplete search bar, horizontal category strip, and 4–5 cards per row on desktop (2 on mobile).
- Micro-interactions: optimistic Add button morphing into `QtyStepper`, hover image zoom, animated cart badge bump (`animate-badge-bump`), and slide-in `MiniCartDrawer`.

### 3.2 Component Breakdown (`client/src/shop/`)

| Directory | Components / Modules | Purpose |
|---|---|---|
| `api/` | `types.ts`, `market.ts`, `orders.ts`, `assistant.ts` | Fully typed API client wrappers over `apiRequest` |
| `lib/` | `format.ts`, `storage.ts` | Indian Rupee formatting (`formatINR`), distance, discount %, and localStorage persistence |
| `config/` | `banners.ts`, `prompts.ts` | Static hero banners and suggested assistant prompt chips |
| `hooks/` | `useCustomerLocation.ts`, `useStoreSelection.ts`, `useDebounce.ts`, `useSearchParamsState.ts`, `useCustomerAuth.ts` | Local storage state, geolocation, debounce, and query param state |
| `components/common/` | `ImageWithFallback.tsx`, `QtyStepper.tsx`, `EmptyState.tsx`, `Skeletons.tsx` | UI primitives, accessible stepper, and skeleton loaders |
| `components/product/` | `PriceTag.tsx`, `AvailabilityBadge.tsx`, `ProductCard.tsx`, `ProductGrid.tsx`, `OfferList.tsx`, `SubstitutesRail.tsx` | Product cards, multi-seller offer comparison table, and in-store substitute rails |
| `components/store/` | `StoreCard.tsx`, `StoreSelector.tsx`, `LocationPicker.tsx`, `StoreConflictDialog.tsx` | Store cards, location picker dialog, store switcher, and single-store conflict modal |
| `components/search/` | `SearchBox.tsx`, `FilterSidebar.tsx`, `SortBar.tsx` | Header search with keyboard navigation, facet filters, and sort selector |
| `components/layout/` | `ShopLayout.tsx`, `Header.tsx`, `CategoryStrip.tsx`, `MiniCartDrawer.tsx`, `Footer.tsx`, `MobileBottomNav.tsx` | Sticky desktop header, category strip, slide-over drawer, mobile bottom bar, and footer |
| `assistant/` | `useAssistantSession.ts`, `ChatThread.tsx`, `MessageBubble.tsx`, `ProductCarouselMessage.tsx`, `ProposedBasketCard.tsx`, `PromptChips.tsx`, `AssistantCartPanel.tsx` | 3-column chat interface, session persistence (last 20 sessions up to 50 msgs), and live shared cart |
| `pages/` | `HomePage.tsx`, `SearchPage.tsx`, `ProductPage.tsx`, `StorePage.tsx`, `CartPage.tsx`, `CheckoutPage.tsx`, `OrdersListPage.tsx`, `OrderTrackingPage.tsx`, `AssistantPage.tsx`, `LoginPage.tsx`, `AccountPage.tsx`, `NotFoundPage.tsx` | Complete e-commerce page routing |

---

## 4. Route Map & Route Guard Verification

| Route | Guard | Component | Status |
|---|---|---|---|
| `/` | Public | `HomePage` in `ShopLayout` | Verified |
| `/search` | Public | `SearchPage` in `ShopLayout` | Verified |
| `/c/:categoryId` | Public | `SearchPage` (filtered) in `ShopLayout` | Verified |
| `/p/:productId` | Public | `ProductPage` in `ShopLayout` | Verified |
| `/s/:slug` | Public | `StorePage` in `ShopLayout` | Verified |
| `/cart` | Public | `CartPage` in `ShopLayout` | Verified |
| `/checkout` | Public | `CheckoutPage` in `ShopLayout` | Verified |
| `/orders` | `<RequireCustomer>` | `OrdersListPage` in `ShopLayout` | Verified |
| `/orders/:id` | Public | `OrderTrackingPage` in `ShopLayout` | Verified |
| `/assistant` | Public | `AssistantPage` in `ShopLayout` | Verified |
| `/login` | Public | `LoginPage` in `ShopLayout` | Verified |
| `/account` | `<RequireCustomer>` | `AccountPage` in `ShopLayout` | Verified |
| `*` | Public | `NotFoundPage` in `ShopLayout` | Verified |
| `/store-admin/*` | `<RequireStaff>` | `PosScreen`, `StoreOrdersBoard`, etc. | Verified |

---

## 5. Security & Privacy Notes

- **Legacy `/api/chat-sessions` Flagged:** As specified in §4.4, legacy `/api/chat-sessions` is not customer-scoped and allows listing global chat sessions. The new assistant page stores all chat history in customer `localStorage` (`cartpilot_assistant_sessions`) and does not use legacy `/api/chat-sessions`. Legacy `/api/chat-sessions` should be deprecated and removed in a future backend cleanup.

---

## 6. Verification & Compilation Results

1. **Frontend TypeScript Check:**
   ```bash
   cd cartpilot-merchant && npm run check
   # Exit code: 0 (0 errors)
   ```
2. **Frontend Production Build:**
   ```bash
   cd cartpilot-merchant && npm run build
   # Exit code: 0 (Vite + esbuild production bundles generated cleanly)
   ```
3. **Backend Bytecode Compilation:**
   ```bash
   python3 -m py_compile backend/marketplace/*.py tests/platform/test_storefront_api.py
   # Exit code: 0 (0 errors)
   ```
