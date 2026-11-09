# 07 — Consumer Storefront Revamp (E-commerce UI + Dedicated Assistant Page)

> **Audience:** the coding agent implementing this. Read the whole file first.
> **Owner:** Kshitij. He reviews the result before anything else changes.
> **Depends on:** `05_STORE_PLATFORM_IMPLEMENTATION_PLAN.md` (Phases 0–5 done). The backend rules in 05 (§3 invariants, single writer, server-authoritative pricing) still apply.

---

## 0. Ground rules

1. **No git operations.** Don't commit, push, branch or open PRs. Kshitij does all of that.
2. **Don't run the test suite** unless Kshitij asks. You may run `pnpm/npm run build` or `tsc --noEmit` to check that the code compiles.
3. When you're done, write `docs/specs/progress/STOREFRONT_REVAMP_REPORT.md` with:
   - the files added, changed or moved
   - any deviations from this spec and why
   - open questions
   - a manual test script (URLs and clicks)
4. **Store-admin pages (`/store-admin/*`) are out of scope.** Don't restyle them. The only change there is the route protection fix in §3.3.
5. **Branding:** use Flipkart-style *layout patterns* (dense header with a big search bar, category strip, filter sidebar + product grid, "other sellers" list on the product page). **Don't** copy Flipkart's logo, name, colours, icons, illustrations or any of its assets. The brand is **CartPilot**, with its own palette (§6.1).
6. Keep the existing UI kit (`client/src/components/ui/*`, Tailwind v4, lucide-react, framer-motion). Don't add another component library.

---

## 1. What we're building

The customer side becomes a proper e-commerce website: browse, search, filter, product pages, a cart page, checkout and orders. It also gets **one dedicated page for the AI shopping assistant** (`/assistant`).

The key idea: **the assistant is just another way to fill the same cart.** It never places orders or holds stock on its own. Whatever it recommends goes into the shared cart (`CartContext`), and the customer checks out through the normal `/checkout` flow. That keeps one checkout path, one reservation path and one set of rules.

### 1.1 Current state (what you're starting from)
- **Customer pages:** `pages/marketplace/{MarketplaceLayout, MarketplaceHomePage, StoreProfilePage, CheckoutPage, OrderTrackingPage}.tsx`. Search, filters, product pages and the cart all live loosely inside the home page and layout. There's no `/search`, no `/p/:id` product page and no `/cart` page.
- **Cart:** `contexts/CartContext.tsx`. Single-store cart in localStorage (`cartpilot_market_cart`), with `addToCart` returning `{conflict}` and `clearAndAddToCart`. **Keep this API**; extend it if needed (§5.6).
- **API client:** `lib/api/platform.ts` (`apiRequest`, `platformApi`, token helpers).
- **Old chat:** `pages/buyer/BuyerApp.tsx` (1,888 lines). It calls legacy `/api/chat` → `backend/agents/buyer_graph.py`. **That graph still reads the legacy `catalog` table and isn't store-aware.** It also checks out through legacy `/api/checkout/create-order` (the old mandates), not `/api/orders`. **Don't reuse this flow.** §4 defines a new store-aware assistant endpoint.
- **Legacy `/api/chat-sessions`** isn't scoped to a customer, so anyone can list everyone's sessions. **Don't use it** from the new assistant page (§4.4).
- **Routing:** `App.tsx` uses wouter. The auth-redirect effect currently lets `/store-admin/*` through **without** a staff login (see §3.3).

### 1.2 Backend endpoints available (public marketplace)
```
GET  /api/market/stores?lat&lng&radius_km
GET  /api/market/stores/{slug}
GET  /api/market/search?q&lat&lng&radius_km&store&category&in_stock_only&page
GET  /api/market/products/{product_id}?lat&lng
GET  /api/market/products/{product_id}/substitutes?store=<slug>
POST /api/auth/otp/request   POST /api/auth/otp/verify   GET /api/auth/me
POST /api/orders   GET /api/orders   GET /api/orders/{id}   POST /api/orders/{id}/cancel
```
Read the actual response shapes from `backend/marketplace/routes.py`, `backend/marketplace/search.py` and `backend/orders/routes_customer.py` before typing them. Put the TS types in `src/shop/api/types.ts`.

---

## 2. Small backend additions (allowed, additive only)

These are the only backend changes in this spec. All of them read **only** from `listing_search` (and `categories` / `stores` for metadata) and must never return `available_qty`, `on_hand`, `cost_paise` or anything from unlisted items, paused stores or draft stores (invariant I6).

### 2.1 Extend `GET /api/market/search`
Add these optional query params:
- `sort`: `relevance` (default), `price_asc`, `price_desc`, `distance`, `newest`
- `min_price_paise`, `max_price_paise`
- `brand` (repeatable: `?brand=Amul&brand=Nestle`)
- `page_size` (default 24, max 60)

The response must also include:
- `total` (count for pagination)
- `facets`: `{ brands: [{name, count}], categories: [{id, name, count}], price: {min_paise, max_paise} }`, computed over the filtered set **before** the brand and price filters are applied (standard facet behaviour)

### 2.2 `GET /api/market/categories?lat&lng&radius_km`
Returns the category tree (id, name, parent_id, icon key if any) **with the count of visible items** within the radius. Hide empty categories. It powers the category strip and the category page.

### 2.3 `GET /api/market/suggest?q&lat&lng`
Autocomplete, max 8 results: `[{type: 'product'|'category'|'brand'|'store', label, id_or_slug}]`. Use trigram similarity on `listing_search.product_name`, plus category, brand and store name matches. It must respond in under 150 ms on demo data, so add an index if needed (in a new migration file; never edit applied ones).

### 2.4 Optional: `mrp_paise` in `listing_search`
If you want strike-through prices and "x% off" labels, add `mrp_paise` to the `listing_search` read model through a **new migration**, populated from `store_products.mrp_paise` in `listing_index.refresh_listing`. Then run the rebuild command (document it in the report; don't run it yourself unless allowed). MRP is a public price, so exposing it is fine. If you skip this, the UI just hides the discount label.

### 2.5 Assistant endpoint
See §4.2.

---

## 3. Routing and app structure

### 3.1 Route map (customer)
| Path | Page | Notes |
|---|---|---|
| `/` | `HomePage` | |
| `/search` | `SearchPage` | All filters live in the URL query string (§5.3) |
| `/c/:categoryId` | `SearchPage` with category preset | Same component |
| `/p/:productId` | `ProductPage` | `?store=<slug>` preselects the offer |
| `/s/:slug` | `StorePage` | Replaces the current `StoreProfilePage` |
| `/cart` | `CartPage` | |
| `/checkout` | `CheckoutPage` | Keep the existing logic; restyle to the new layout |
| `/orders` | `OrdersListPage` | Needs a customer login |
| `/orders/:id` | `OrderTrackingPage` | Existing; restyle |
| `/assistant` | `AssistantPage` | Dedicated chat page (§4) |
| `/login` | `LoginPage` | Customer OTP. `?next=` redirects back afterwards |
| `/account` | `AccountPage` | Minimal: phone, name, orders link, logout |
| `/pay`, `/checkout/pay` | `FakeRazorpayCheckout` | Unchanged |
| `/market`, `/buyer`, `/buyer/*` | redirect → `/` | |
| `*` | `NotFoundPage` | Uses the shop layout, with a search box and an "Ask the assistant" link. **Stop sending unknown routes to the home page.** |

### 3.2 Folder structure
Create `client/src/shop/` and move the customer code there:
```
shop/
  api/            types.ts, market.ts (typed wrappers over apiRequest), orders.ts, assistant.ts
  hooks/          useLocation.ts (customer geo), useSearchParamsState.ts, useDebounce.ts, useCustomerAuth.ts
  layout/         ShopLayout.tsx, Header.tsx, CategoryStrip.tsx, Footer.tsx, MobileBottomNav.tsx, MiniCartDrawer.tsx
  components/     ProductCard.tsx, ProductGrid.tsx, PriceTag.tsx, AvailabilityBadge.tsx, StoreSelector.tsx,
                  LocationPicker.tsx, SearchBox.tsx (with suggest), FilterSidebar.tsx, SortBar.tsx,
                  QtyStepper.tsx, StoreConflictDialog.tsx, OfferList.tsx, EmptyState.tsx, Skeletons.tsx
  pages/          HomePage, SearchPage, ProductPage, StorePage, CartPage, CheckoutPage, OrdersListPage,
                  OrderTrackingPage, AssistantPage, LoginPage, AccountPage, NotFoundPage
  assistant/      ChatThread.tsx, MessageBubble.tsx, ProductCarouselMessage.tsx, PromptChips.tsx,
                  AssistantCartPanel.tsx, useAssistantSession.ts
```
- Move or rename the existing `pages/marketplace/*` files into `shop/pages/*`, keeping their working logic (checkout and order tracking especially). Delete the old files only once nothing imports them.
- **Don't delete `pages/buyer/BuyerApp.tsx`.** Just stop routing to it, and list it in the report as "safe to delete after review".
- `App.tsx`: wrap all customer routes in `<ShopLayout>` (except `/pay`). Store-admin routes keep `StoreAdminLayout`.

### 3.3 Auth and route protection fix
- Customer routes are public, **except** `/orders`, `/orders/:id`, `/account` and the final "place order" step of checkout, which need a **customer** token. Without one, redirect to `/login?next=<current path>`.
- `/store-admin/*` must require a **staff** token. Without one, redirect to `/auth`. (This is a fix; the current effect lets it through.)
- Replace the "everything not public goes to `/auth`" effect with explicit route guards (`<RequireCustomer>`, `<RequireStaff>`). That's easier to reason about.
- A customer token and a staff token must not be confused. Read `kind` from `/api/auth/me` and keep the customer session separate in `useCustomerAuth`. If `AuthContext` currently mixes them, split them or add a `kind` field, and say what you did in the report.

### 3.4 Data fetching
- Add `@tanstack/react-query` (v5) for caching and request deduplication. Wrap the app in a `QueryClientProvider`.
- Query keys must include every filter plus the location, e.g. `['search', {q, category, store, sort, brands, min, max, inStock, page, lat, lng}]`.
- `staleTime`: search and categories 30s; product 15s; stores 5 min.
- **Never cache anything for checkout or order placement.** Those always hit the server.

---

## 4. The assistant (`/assistant`)

### 4.1 Behaviour
- It's a full-page chat inside `ShopLayout`, so the header, search and cart icon stay visible.
- **Desktop layout:** a left column (240px) of chat sessions and a "New chat" button; the centre is the chat thread; a right column (320px) shows the **live shared cart** (`AssistantCartPanel`) with a "Go to checkout" button.
- **Mobile:** just the thread. The cart is reachable through the header cart icon / a bottom sheet, and the sessions through a sheet.
- A **store context chip** above the input reads "Shopping at: <store name> ▾" or "All stores near you ▾". It's the same `StoreSelector` as the header, and changing it updates the assistant's context for the next message.
- **Prompt chips** appear on an empty thread, e.g. "Breakfast for 4 under ₹500", "Monthly groceries for 2", "What's on offer near me?", "Find a substitute for …". Keep them static in a config file.
- **Assistant replies can contain:**
  - text (render markdown safely: no raw HTML)
  - a **product carousel**: horizontal `ProductCard`s with Add / QtyStepper, availability badge, store name and price
  - a **proposed basket**: a list with qty and a subtotal, plus "Add all to cart" and an edit-per-line option
  - **clarifying-question chips** (tap to answer)
- **Adding to cart from chat** goes through `CartContext.addToCart`. If the item is from a different store than the cart, show the same `StoreConflictDialog` used everywhere else.
- **The assistant never checks out.** If the user says "order it" or "checkout", the reply says the items are in the cart and shows a "Review cart & checkout" button linking to `/cart`.
- Show a typing indicator while waiting. Disable the input while a request is in flight. On error, show the message inline with a Retry button.
- Add an entry point everywhere: an "Ask CartPilot" button in the header, an `EmptyState` CTA on searches with no results, and a link on out-of-stock product pages ("Ask for an alternative").
  - **The no-results CTA pre-fills the query**: `/assistant?q=<search text>` starts a new chat with that message.

### 4.2 Backend: `POST /api/market/assistant/chat`
Create `backend/marketplace/assistant.py` with the route in `backend/marketplace/routes.py` (or a new router mounted in `main.py`). **Don't modify `buyer_graph.py` or legacy `/api/chat`.**

Request:
```json
{
  "message": "breakfast for 4 under 500",
  "history": [{"role":"user|assistant","content":"..."}],   // last 10 turns max, client-sent
  "store_slug": "sharma-mart-jaipur" | null,                 // null = all nearby stores
  "lat": 26.9, "lng": 75.8,
  "cart": {"store_slug": "...", "items": [{"product_id":"...","qty":2}]}  // for context only
}
```
Response:
```json
{
  "reply": "Here's a breakfast basket for 4 at Sharma Mart, ₹468 total.",
  "blocks": [
    {"type":"products", "title":"Options", "items":[ListingCard...]},
    {"type":"basket", "store_slug":"...", "lines":[{"product": ListingCard, "qty":2}], "subtotal_paise":46800},
    {"type":"choices", "question":"Veg only?", "options":["Yes","No preference"]}
  ]
}
```
`ListingCard` is the **same public shape the search endpoint returns** (product_id, name, brand, image_url, price_paise, availability, store_slug, store_name, distance_km), so the frontend reuses `ProductCard`.

Implementation rules:
- Use the store-aware pieces that already exist: `backend/marketplace/search.py` (`search_marketplace`) and `backend/agents/buyer_agent.py` (`generate_cart_proposal(..., store_id)`), plus the existing LLM adapter in `backend/engine/llm.py`, with a strict JSON output schema and a retry on malformed JSON.
- **Every product in the response must be re-fetched from `listing_search` by id and filtered to `visible = true`.** The LLM's own fields are never trusted, so prices, names and availability always come from the DB. Drop any id the LLM invents.
- A basket must be **single-store**. If `store_slug` is null, choose the nearest store that can fulfil most of the basket and say which store in `reply`.
- The endpoint has **no side effects**: no reservations, no orders, no cart writes on the server.
- Rate-limit it to 20 requests/min per IP, with a 20s timeout. If the LLM fails, fall back to a plain search for the message and reply "Here's what I found for …".
- No auth is required. If a customer token is present, you may log the conversation against the customer (see §4.4); otherwise don't persist anything server-side.

### 4.3 MCP parity
Don't change `backend/mcp_server.py`. If you notice a big behaviour mismatch between the MCP tools and the new endpoint, note it in the report.

### 4.4 Chat sessions
- **MVP:** store sessions in **localStorage** (`cartpilot_assistant_sessions`, keeping the last 20, each up to 50 messages). Title a session by its first user message (truncated to 40 chars).
- Don't use legacy `/api/chat-sessions`, since it isn't customer-scoped. Flag that endpoint in the report as a privacy issue to fix or remove.

---

## 5. Page-by-page spec

### 5.1 `ShopLayout` / `Header`
**Desktop header** (sticky, 64px):
- logo (left) → `/`
- `LocationPicker` pill: "Deliver to / Pickup near: <area or pincode> ▾"
- `SearchBox`: wide, autocomplete from `/api/market/suggest` (debounce 200ms, keyboard navigation, Enter goes to `/search?q=`)
- `StoreSelector`: "All stores ▾" / a store name
- "Ask CartPilot" button (sparkle icon) → `/assistant`
- Login / account menu (Orders, Account, Logout)
- Cart icon with a count badge, which opens `MiniCartDrawer`

Below the header, a `CategoryStrip`: horizontally scrollable top-level categories from `/api/market/categories`. Each item links to `/c/:id`.

**Mobile:**
- the header collapses to logo + location + cart, with the search bar on a second row
- `MobileBottomNav`: Home, Categories, Assistant, Cart, Account

`Footer`: simple links and an "Are you a store owner? Sell on CartPilot" link to `/auth`.

### 5.2 `HomePage`
1. **Location gate:** if no location is set, show a `LocationPicker` card first (browser geolocation button + pincode/city input). Store it in localStorage `cartpilot_customer_location` as `{lat, lng, label}`. With no location at all, still show the page, using all live stores without distance.
2. Hero banner carousel: 2–3 static slides from `shop/config/banners.ts`, linking to categories or the assistant. No external images; use CSS gradients plus lucide icons.
3. "Shop by category": a tile grid from `/api/market/categories`.
4. "Stores near you": a horizontal list of store cards (name, distance, open/closed now, fulfillment modes), linking to `/s/:slug`.
5. Product rails, each a horizontal `ProductGrid` that calls `/api/market/search` with a fixed query:
   - "Popular near you" (no q, sort=relevance, in_stock_only)
   - one rail per top-3 category by count
   - if MRP exists (§2.4): "Best deals" (sort by discount; skip if unsupported)
6. An assistant promo card: "Tell us what you need, we'll build the basket" → `/assistant`.

Each section shows skeletons while loading and hides itself if it comes back empty.

### 5.3 `SearchPage` (`/search`, `/c/:categoryId`)
- **The URL is the source of truth:** `q, category, store, sort, brand[], min, max, in_stock, page`. Changing a filter updates the URL (replace, not push, for slider drags; push for discrete changes), and the back button works.
- **Left `FilterSidebar`** (desktop), becoming a "Filters" bottom sheet plus a sort sheet on mobile:
  - Category (from facets)
  - Store (radio list of nearby stores, plus "All stores")
  - Availability: "In stock only" toggle
  - Price range: a slider with min/max inputs, bounded by `facets.price`
  - Brand: a checkbox list with counts and a search-within-brands box when there are more than 10
  - "Clear all" link, and applied-filter chips above the grid, each with an ×
- **`SortBar`:** Relevance, Price ↑, Price ↓, Distance, Newest. Shows "Showing 1–24 of N results for 'q'".
- **`ProductGrid`:** responsive columns of 2 / 3 / 4 / 5 (sm / md / lg / xl). Use numbered pagination; it's simpler and keeps the URL shareable.
- **`ProductCard`:**
  - image (lazy, fixed aspect ratio, placeholder on error), brand (muted), name (2-line clamp), `PriceTag` (+ MRP strike-through and % off if available), `AvailabilityBadge`
  - in "All stores" mode, a line showing "at <store name> · 1.2 km" and "+N more stores" when grouped results have more than one offer
  - an Add button that becomes a `QtyStepper` once the item is in the cart
  - out-of-stock cards are greyed out, with the Add button replaced by "See alternatives" (product page)
- **Grouped results** ("All stores" mode, where the backend groups by product): the card shows the **best offer** (in stock first, then nearest, then cheapest), and Add uses that offer's store.
- **Empty state:** "No results for 'q'", with suggestions (clear filters / check spelling) and an **"Ask the assistant"** CTA that goes to `/assistant?q=<q>`.

### 5.4 `ProductPage` (`/p/:productId`)
- **Left:** an image gallery (thumbnails + main image).
- **Right:**
  - brand, name, pack size/unit
  - selected offer: price (+ MRP/discount), store name with a link, distance, `AvailabilityBadge`
  - `QtyStepper` + **Add to cart** + **Buy now** (Buy now adds and goes to `/cart`)
  - fulfillment modes available at that store, shown as icons for pickup / delivery / reserve
- **"Available at other stores"** (`OfferList`, Flipkart's "other sellers" pattern): a table of all offers from `/api/market/products/{id}` showing store, distance, price, availability and a "Select" button that switches the selected offer and updates `?store=`.
- **If the selected offer is out of stock:** show "Similar items in this store" from `/substitutes?store=` plus the "Ask the assistant" link.
- Description and attributes in a collapsible section.
- Breadcrumbs: Home › Category › Product.

### 5.5 `StorePage` (`/s/:slug`)
- **Header band:**
  - store name, address, distance, open/closed now (computed from `opening_hours` in the store's timezone), fulfillment modes, delivery radius/fee/min order
  - a "Shop this store" button that sets the global `StoreSelector` to this store
- Category tabs (the categories this store has), plus an in-store search box. Both reuse `SearchPage` internals with `store=<slug>` fixed.
- **Paused or closed store:** show a banner, show products as browse-only and disable Add.

### 5.6 Cart: `MiniCartDrawer` + `CartPage`
- The drawer (right sheet) shows the store name, lines with steppers, the subtotal, and "View cart" / "Checkout" buttons.
- **`CartPage`:**
  - **Left:** a store header (name, switch-store warning), lines with image, name, unit price, `QtyStepper`, remove, and a line total. Add "Save for later" only if it's simple (localStorage); otherwise skip it.
  - **Right:** "Price details" (subtotal, delivery fee if delivery is chosen later and shown as "calculated at checkout", total) plus a **Place order** button → `/checkout`. Show a **min order warning** if the subtotal is below `minOrderPaise`.
- **Revalidation on load:** for each line, fetch fresh offer data for that store (`/api/market/products/{id}?…`, or a batch call if you add one; a batch endpoint is an allowed additive backend change).
  - price changed: update the line and show a "Price updated" toast
  - item now `out_of_stock` or not visible: mark it "Unavailable", exclude it from the total, and offer "Remove" or "See alternatives"
  - this is UX only; the server still re-prices and re-checks stock at order time
- Empty cart: illustration-free empty state, with "Continue shopping" and "Ask the assistant" buttons.
- **`CartContext` changes allowed:**
  - add `setItemUnavailable` / a `lastValidatedAt` field
  - add `replaceItems(store, items)`, used by "Add all to cart" from an assistant basket. If the cart has another store, it shows the conflict dialog first.

  Keep the single-store rule and the `conflict` return value.

### 5.7 `CheckoutPage`
Keep the current working logic (order creation, Razorpay/bypass handoff, 409 handling) and restyle it into steps:
1. **Login** (inline OTP if not logged in)
2. **Fulfillment:** pickup / delivery / reserve (only the modes the store offers); an address form for delivery with a radius check message from the server; a slot picker if the store supports it
3. **Review:** lines, totals, store info
4. **Pay / Confirm**

Rules:
- Generate the `idempotency_key` **once per checkout attempt** and keep it in state, so double-clicking "Place order" can't create two orders.
- On **409 InsufficientStock**, show the unavailable items inline, with "Remove and continue" or "See alternatives", and no generic error toast.
- After success, clear the cart and go to `/orders/:id`.

### 5.8 Orders
- `OrdersListPage`: a list of the customer's orders (status pill, store, date, total) → detail.
- `OrderTrackingPage`: keep the existing logic (timeline from `order_events`, 10s polling, pickup code, cancel when allowed) and restyle it to the new layout.

### 5.9 `LoginPage`
A phone input → OTP input (use the existing `ui/input-otp.tsx`), then redirect to `?next=`. In dev mode, show a hint that `123456` works, but **only when** `import.meta.env.DEV` is true.

---

## 6. Design system

### 6.1 Tokens
Define CSS variables in `index.css` under `.shop` (the root class on `ShopLayout`), so store-admin styling is unaffected:
- **Primary:** a deep teal or indigo (pick one and document it), with a contrasting accent for CTAs (amber/orange family for "Add to cart" / "Buy now").
- **Neutrals:** a page background slightly off-white (`#f5f6f8`-ish) with white cards, Flipkart-style density.
- **Availability colours:** in stock = green, few left = amber, out of stock = grey. **The text label is always shown**; never rely on colour alone.
- **Radius:** 8px on cards and 6px on buttons. Shadows are subtle.
- **Dark mode:** support it through the existing `ThemeContext`, with every token redefined for dark.

### 6.2 Formatting
- Money: `formatINR(paise)` → `₹1,249` (Indian digit grouping via `Intl.NumberFormat('en-IN', {style:'currency', currency:'INR', maximumFractionDigits: 0})`, with paise shown only when non-zero). Put it in `shop/lib/format.ts` and use it everywhere.
- Distances: `0.8 km`, `12 km`.
- Never show stock quantities. Only the three availability labels.

### 6.3 Quality bar
- Mobile-first. No horizontal scroll at 360px width. Tap targets are at least 40px.
- Every async section has a skeleton, an empty state and an error state with retry.
- Images: `loading="lazy"`, fixed aspect ratio (no layout shift), and a fallback placeholder.
- Accessibility:
  - all interactive elements reachable by keyboard
  - the search suggest list uses the combobox ARIA pattern
  - focus is trapped inside drawers/sheets (the ui kit handles this)
  - every icon-only button has an `aria-label`
- Performance: lazy-load routes (`React.lazy`) for `AssistantPage`, `CheckoutPage` and all store-admin pages, so the home page bundle stays small.

---

## 7. Consistency rules (frontend side)

1. **The server is authoritative** for price, availability and totals. The UI only displays what the API returned, and re-validates at the cart and checkout.
2. **There's one cart and one checkout path.** The search pages, product page, store page and assistant all write to `CartContext`, and only `/checkout` creates orders.
3. **The single-store cart rule is enforced in one place** (`CartContext` + `StoreConflictDialog`). No page implements its own version.
4. **Prices come only from API responses:** never from assistant text, never computed from the LLM.
5. **Location and store selection are global state** (a context or a tiny store), persisted in localStorage, and included in every relevant query key, so changing store or location refetches everything consistently.

---

## 8. Acceptance criteria

1. `/` shows categories, nearby stores and product rails for the saved location, and the page works with no location set.
2. Typing in the search bar shows suggestions. Pressing Enter opens `/search?q=` with results, facets, sort and pagination. All filters are reflected in the URL and survive a refresh and the back button.
3. Selecting a store in the header limits every listing (home rails, search, category) to that store. "All stores" shows grouped results with a best offer and "+N more stores".
4. The product page lists every store offer. Switching offers changes the price, availability and the store that Add uses.
5. Adding an item from store B while the cart has store A items shows the conflict dialog, from **any** page including the assistant.
6. The cart page revalidates lines and clearly marks price changes and unavailable items. Checkout creates exactly one order even with a double click, and 409s are shown inline.
7. `/assistant`:
   - "breakfast for 4 under 500" returns a single-store basket with real catalog items and DB prices
   - "Add all to cart" fills the shared cart, and the right panel updates live
   - "checkout" in chat points to `/cart` and doesn't place an order
   - the network tab shows no call to legacy `/api/chat` or `/api/chat-sessions`
8. Visiting `/store-admin/pos` without a staff token redirects to `/auth`. Visiting `/orders` without a customer token redirects to `/login?next=/orders`.
9. No public response, and nothing in the UI, shows stock quantities or cost prices.
10. `npm run build` (or the project's build command) passes with no TypeScript errors.

---

## 9. Tests to write (Kshitij runs them)
- **Backend** (`tests/platform/test_storefront_api.py`):
  - search with sort, price and brand filters plus correct facets
  - `suggest` returns only visible items
  - `categories` counts exclude hidden items
  - the assistant endpoint (with the LLM mocked) drops invented product ids, overrides LLM prices with DB prices, and returns a single-store basket
  - no private fields in any response
- **Frontend:** if a test runner is already set up (check `package.json`), add tests for `CartContext` (conflict rule, `replaceItems`) and `formatINR`. If there's no runner, don't add one; just list these as manual checks in the report.

---

## 10. Out of scope
Wishlist synced to the server, reviews and ratings, coupons, multi-store carts, SSR/SEO, push notifications, voice input in the assistant, and restyling store-admin pages.
