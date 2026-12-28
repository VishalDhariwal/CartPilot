# 🛒 CartPilot: Explainable Agentic Commerce Platform
**Currently working on azure deployment 
> **Autonomous AI Shopping Agents with Deterministic Guardrails, 4-Tier Hybrid Recommendations, Cryptographic Mandate Chains, and Merchant Autonomy Levers.**

[![Production Ready](https://img.shields.io/badge/Status-Production_Ready-emerald?style=for-the-badge&logo=statuspage&logoColor=white)](https://github.com/VishalDhariwal/CartPilot)
[![Architecture](https://img.shields.io/badge/Architecture-Event--Driven_Microservices-blue?style=for-the-badge&logo=apachekafka&logoColor=white)](docker-compose.yml)
[![FastAPI](https://img.shields.io/badge/Backend-FastAPI_0.110+-teal?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![PostgreSQL](https://img.shields.io/badge/Database-PostgreSQL_16_RLS-336791?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Typesense](https://img.shields.io/badge/Search-Typesense_Sub--5ms-red?style=for-the-badge&logo=typesense&logoColor=white)](https://typesense.org)
[![React 18](https://img.shields.io/badge/Storefront-React_18_TypeScript_Vite-61DAFB?style=for-the-badge&logo=react&logoColor=black)](cartpilot-merchant/)
[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg?style=for-the-badge)](LICENSE)

<br/>

[Explore Storefront](http://localhost:8000/market/) • [Merchant Backoffice](http://localhost:8000/store-admin/) • [Smart POS Counter](http://localhost:8000/store-admin/pos) • [API & MCP Specs](http://localhost:8000/mcp)

</div>

---

## 🖼️ Storefront Preview & Frontend Performance

![CartPilot Hyperlocal Storefront](docs/assets/storefront-home.jpg)

Measured end-to-end on the full Docker stack (`http://localhost:8000` behind Traefik v3.1) using **Lighthouse 13.9.1** (`/` Mobile simulated Slow 4G, 3-run median):

| Metric | Before | After | Change |
| --- | ---: | ---: | ---: |
| **Lighthouse Score (`/` Mobile)** | `55 / 100` | **`99 / 100`** *(100 with preloaded hero)* | **+44 pts** |
| **Lighthouse Score (`/` Desktop)** | `70 / 100` | **`100 / 100`** | **+30 pts** |
| **LCP (`/` Mobile, Slow 4G)** | `15.51 s` | **`1.55 s`** *(`1.52 s` with hero)* | **-90.0%** |
| **TTI (`/` Mobile)** | `21.87 s` | **`2.82 s`** | **-87.1%** |
| **Initial Transfer (`/` Mobile)** | `4.18 MB` | **`282.6 KB`** | **-93.2%** |
| **Initial Requests (`/`)** | `73` | **`11`** | **-84.9%** |
| **Razorpay on non-payment routes** | `58 reqs (~824 KB)` | **`0 reqs`** *(loaded on `/pay`)* | **-100%** |
| **`index.html` (raw)** | `367.7 KB` | **`876 B`** | **-99.8%** |
| **Entry JS Bundle (raw / gzip)** | `2.23 MB / 539 KB` | **`526.6 KB / 160 KB`** *(74 chunks)* | **-76.4%** |
| **Favicon** | `399.2 KB` | **`1.7 KB`** (`favicon-32.png`) | **-99.6%** |
| **`GET /api/market/search`** | `12.5 KB` | **`1.5 KB`** *(Brotli)* | **-87.7%** |
| **Product `/p` & Store `/s` CLS** | `0.338 / 0.295` | **`0.000 / 0.000`** | **Scores `38→93`, `40→92`** |

---

## 📌 Executive Summary

**CartPilot** is an enterprise-grade retail operating system and e-commerce platform designed for supermarkets, grocery chains, dark stores, and neighborhood kirana stores. Built from the ground up to solve the operational friction of traditional retail, CartPilot unifies in-store checkout counters, online storefronts, inventory intelligence, and autonomous AI agents into a single, real-time reactive ecosystem.

Whether handling a 200-item offline counter queue during an internet blackout, auto-bundling ingredients for a customer cooking *Biryani* or *Halwa*, or autonomously reordering fast-depleting stock based on supplier lead times, CartPilot provides the speed, resilience, and polish demanded by modern high-velocity retail.

---

## 💎 The CartPilot Product Suite

```
                                  ┌──────────────────────────────┐
                                  │   CartPilot Retail Cloud     │
                                  └──────────────┬───────────────┘
                                                 │
            ┌────────────────────┬───────────────┴───────────────┬────────────────────┐
            │                    │                               │                    │
┌───────────▼──────────┐ ┌───────▼──────────────┐ ┌──────────────▼─────┐ ┌────────────▼─────────┐
│   CartPilot POS      │ │ Hyperlocal Storefront│ │  StoreOS Cockpit   │ │  Autonomous Copilot  │
│                      │ │                      │ │                    │ │  & MCP Agent Mesh    │
│ • Voice-to-Bill (F2) │ │ • Sub-5ms Typo Search│ │ • Live Order Inbox │ │ • FastMCP Server     │
│ • Scale & Scanner    │ │ • Recipe Knowledge   │ │ • Shift Cash P&L   │ │ • Text-to-SQL Engine │
│ • Offline Kafka Sync │ │ • Live Order Track   │ │ • Lead-Time POs    │ │ • Restock Autopilot  │
└──────────────────────┘ └──────────────────────┘ └────────────────────┘ └──────────────────────┘
```

### 1. ⚡ CartPilot Smart POS (Counter Checkout)
High-throughput, cashier-friendly point-of-sale designed for split-second counter transactions:
- **Continuous Hands-Free Voice Billing**: Cashiers can speak items freely (e.g. *"2 kg sugar, sooji, amul butter"* or Hindi/Devanagari *"दो किलो चीनी, सूजी, घी"*). Built-in Devanagari and Hinglish numeral and unit parsers automatically map speech to live inventory items.
- **Recipe Bundle Detection**: Speaking dish names (e.g. *"Halwa"*, *"Biryani"*) automatically detects the recipe bundle and adds all matching store ingredients to the bill in one action.
- **Hardware Scale & Barcode Integration**: Seamless USB and WebSerial digital scale integration for loose goods (lentils, produce, grains) with auto-tare and tare verification.
- **Offline-First Resilient Sync**: If store internet drops, transactions are cryptographically signed, cached in client-side persistent queues, and streamed via **Apache Kafka** upon reconnection with zero duplicate charges.
- **Split Payments & UPI Dynamic QR**: Immediate on-counter UPI QR generation, cash drawer tracking with exact change computation, and hold-bill capabilities for interrupted checkouts.

### 2. 🛍️ Hyperlocal Customer Storefront & Marketplace
Instant, app-grade progressive web application (PWA) for shoppers:
- **Sub-5ms Typo-Tolerant Search (Typesense)**: Instant multi-language prefix matching across brand names, transliterated Hinglish, and regional names.
- **Smart Culinary Recipe Discovery**: Searching dishes like *"Halwa"*, *"Chai"*, *"Biryani"*, or *"Chole"* automatically surfaces a culinary recommendation banner highlighting all required staple ingredients with one-click basket adds.
- **Multi-Store & Grouped Product Views**: Compare live item prices and stock availability across nearby stores within neighborhood delivery radiuses.
- **Live Order Tracking**: Real-time progress updates from store order confirmation, packaging, and dispatch to doorstep delivery or counter pickup.

### 3. 📊 StoreOS Operations Cockpit (Merchant Management)
The command center for store owners and shift managers:
- **Live Order Inbox & Sound Dispatch**: Distinct acoustic alerts, 1-click status transitions (`Accept` $\rightarrow$ `Pack` $\rightarrow$ `Ready` $\rightarrow$ `Delivered`), and proactive WhatsApp customer links.
- **Automated 5-Action Triage ("Needs You Now")**: Zero clutter. Every operational issue is classified into five direct actionable verbs: `View`, `Resolve`, `Approve`, `Buy`, and `Pay`.
- **Cash Drawer & Shift Reconciliation**: Full shift opening/closing balance tracking, cash drops, discrepancy alerts, and cashier liability logs.
- **3D Isometric Sales Analytics**: Interactive, real-time revenue breakdowns, top-selling category pie charts, and customer retention metrics.
- **Automated Supplier Procurement**: Goods Receipt Notes (GRN), invoice reconciliation, and purchase order tracking with supplier dues ledgers.

### 4. 🤖 Autonomous AI Commerce & Copilot
Enterprise agentic capabilities powered by generative models and the Model Context Protocol:
- **Ask CartPilot (Natural Language Text-to-SQL)**: Store owners can converse with their store data (*"Which items had the highest sales velocity this weekend?"*, *"List suppliers with overdue invoices above ₹25,000"*). Queries are evaluated with AST security guardrails against read-only tenant views.
- **Native FastMCP Agent Support**: AI agents running in Claude Desktop, Cursor, or AutoGPT can autonomously discover store catalogs, propose carts within spend caps, and initiate checkout via standardized Model Context Protocol tools.
- **Lead-Time-Aware Restock Autopilot**: Calculates weighted average daily sales ($\text{ADS}$), supplier lead times, and safety buffers to generate single-click purchase order restock drafts before stockouts occur.

---

## ⚖️ Feature Matrix: Traditional POS vs. CartPilot Enterprise

| Feature | Legacy Kirana POS / ERP | Cloud Generic POS | 🛒 CartPilot Enterprise |
|:---|:---:|:---:|:---:|
| **Counter Voice Billing** | ❌ None | ❌ None | ✅ **Continuous hands-free voice (EN + हिन्दी) with F2 shortcut** |
| **Culinary Recipe Search** | ❌ None | ❌ None | ✅ **Typesense culinary engine (Halwa, Biryani, Chai, etc.)** |
| **Internet Outage Resilience** | ⚠️ Broken | ⚠️ Limited offline | ✅ **Offline queue + Apache Kafka guaranteed sync** |
| **Hardware Scale Integration** | ⚠️ Serial only | ❌ None | ✅ **WebSerial / USB scale auto-tare & loose goods arithmetic** |
| **Hyperlocal E-Commerce Sync** | ❌ Disconnected | ⚠️ Delayed sync | ✅ **Unified single-stock engine with real-time RLS ledger** |
| **AI Shopping Agent Discovery**| ❌ None | ❌ None | ✅ **FastMCP server & Universal Commerce Protocol (UCP)** |
| **Natural Language BI** | ❌ SQL/Static PDF | ❌ Rigid dashboards | ✅ **Ask CartPilot: AST-validated Text-to-SQL conversational BI** |
| **Universal Idempotency** | ❌ Duplicate charges | ⚠️ Partial | ✅ **End-to-end `X-Idempotency-Key` across all mutating APIs** |

---

## 🏛️ System Architecture

CartPilot operates as an event-driven distributed microservices mesh orchestrated via **Traefik v3.1**, with high-performance event streaming through **Apache Kafka** and real-time state caching via **Redis 7**.

```mermaid
flowchart TD
    subgraph Clients["Shoppers, Merchants & AI Agents"]
        StoreFront["🌐 Hyperlocal Storefront (PWA)"]
        CounterPOS["💳 Kirana POS Counter (Touch / Voice / Scale)"]
        MerchantCockpit["📊 StoreOS Merchant Backoffice"]
        AIAgents["🤖 Autonomous MCP Agents (Claude / Cursor)"]
    end

    subgraph Ingress["Reverse Proxy & Gateway"]
        Traefik["🚪 Traefik v3.1 Reverse Proxy (:8000)\n• Dynamic SSL & CORS\n• Rate-Limiting & Request Tracing\n• HMAC Signed Context Injection"]
    end

    Clients -->|HTTPS / WSS / SSE| Traefik

    subgraph Mesh["Microservices Plane (Stateless FastAPI Services)"]
        Identity["🔐 Identity (:8001)\nAuth, Tenants, Staff, Signed Context"]
        StoreOps["📊 StoreOps (:8002)\nCockpit, Today Brief, Cash Drawer, Shifts"]
        Market["🛍️ Market (:8003)\nDiscovery, Recipe Engine, Ratings, FastMCP"]
        Copilot["💬 Copilot (:8004)\nAsk CartPilot, Text-to-SQL, AST Validator"]
        Catalog["📦 Catalog (:8005)\nProducts, Barcodes, CSV Ingestion, Prices"]
        Inventory["📈 Inventory (:8006)\nSingle Stock Writer, FEFO Lot Tracking"]
        POSService["💳 POS (:8007)\nBarcode Engine, Quick Weights, Receipts"]
        Orders["🛒 Orders (:8008)\nOrder State Machine, Razorpay Webhooks"]
        Procurement["🚚 Procurement (:8009)\nSuppliers, POs, GRN Receiving, Dues"]
    end

    Traefik --> Identity & StoreOps & Market & Copilot & Catalog & Inventory & POSService & Orders & Procurement

    subgraph EventStream["Streaming & Search Engine"]
        Kafka["⚡ Apache Kafka 3.7 (:9092)\n• pos-sales-events\n• inventory-adjustments\n• order-lifecycle-stream"]
        Typesense["⚡ Typesense 27.1 (:8108)\n• Sub-5ms Typo-Tolerant Listings Index\n• Multilingual & Intent Keywords Index"]
        RedisStore["⚡ Redis 7 (:6379)\n• Idempotency Cache\n• Distributed Locks\n• Ephemeral PubSub"]
    end

    subgraph DatabaseLayer["Data Persistence"]
        Postgres[("🐘 PostgreSQL 16 (Multi-Tenant RLS)\n• Schemas: identity, catalog, inventory, market, orders, pos, procurement, storeops\n• Cryptographic SHA-256 Audit Hash Chain")]
    end

    Mesh --> Kafka
    Mesh --> RedisStore
    Mesh --> Postgres
    Market --> Typesense

    subgraph WorkerMesh["Async Workers & Reconcilers"]
        Workers["⚙️ Background Workers\n• Kafka Consumers\n• Outbox Event Dispatcher\n• Stock Ledger Reconciler\n• Automatic Safety Stock Scanners"]
    end

    Kafka --> Workers
    Workers --> Postgres
```

---

## 🛠️ Microservices Ecosystem

All services run from a single production-optimized container (`cartpilot:dev`) configured via the `CP_SERVICE` environment variable:

| Service | Port | Primary Schema | Domain & Production Responsibilities |
|---|:---:|:---:|---|
| **`gateway`** | `8000` | — | Traefik v3.1 ingress. SSL termination, rate-limiting, request ID tracing, and forward-auth verification. |
| **`identity`** | `8001` | `identity` | Staff JWT auth, customer OTP authentication, tenant & store lifecycle, and cryptographic HMAC-SHA256 request context signing (`X-CP-Ctx`). |
| **`storeops`** | `8002` | `storeops` | Store manager cockpit, daily performance brief, cash drawer management, shift opening/closing, and customer refund approvals. |
| **`market`** | `8003` | `market` | Public shopper marketplace, store discovery, culinary recipe engine, customer ratings, and FastMCP autonomous shopping agent server. |
| **`copilot`** | `8004` | `copilot` | Natural language text-to-SQL business intelligence with SQLGlot AST validation and strict read-only tenant isolation. |
| **`catalog`** | `8005` | `catalog` | Master product catalog, store-specific SKUs, EAN barcode validation, category hierarchies, tiered pricing, and high-speed CSV imports. |
| **`inventory`** | `8006` | `inventory` | **Authoritative single-writer of stock movements** (`record_movement`), cryptographic hash-chained stock ledger, and FEFO lot tracking. |
| **`pos`** | `8007` | `pos` | Rapid barcode lookup, loose weight calculations, receipt generation, held bills, and offline sales ingestion. |
| **`orders`** | `8008` | `orders` | Online order lifecycle state machine, delivery slot assignment, Razorpay webhook payment reconciliation, and dispute workflows. |
| **`procurement`**| `8009` | `procurement`| Supplier directory, purchase orders (PO), Goods Receipt Notes (GRN), lot-level receiving, and distributor balance ledgers. |
| **`worker`** | — | — | Long-running background jobs: Kafka consumers, transactional outbox dispatchers, reservation TTL cleanup, and stock reorder scans. |
| **`merchant`** | `3000` | — | Unified Single Page Application (React 18 + Vite + Tailwind CSS + Lucide Icons) serving Store Admin, Kirana POS, and Shopper Marketplace. |

---

## 💻 Hardware & Peripheral Compatibility

CartPilot is engineered for immediate plug-and-play compatibility with standard retail hardware:

| Hardware Type | Supported Interfaces | Supported Protocols & Drivers |
|---|---|---|
| **Digital Weighing Scales** | USB, RS232, WebSerial, Bluetooth | Essae, Mettler Toledo, CAS, Generic NCI / POS continuous protocols with auto-tare |
| **Barcode Scanners** | USB HID, Bluetooth 2D, Wireless 2.4G | Code128, EAN-13, EAN-8, UPC-A, QR Code, DataMatrix (zero-configuration keyboard wedge) |
| **Receipt Printers** | USB, Ethernet, Bluetooth | ESC/POS 58mm & 80mm thermal printers with automatic graphic logo and invoice printing |
| **Cash Drawers** | RJ11 / RJ12 | Printer-driven solenoid kick trigger on cash sale confirmation |

---

## 🚀 Quickstart: Running in Production Mode

### 1. Prerequisites
- **Docker Engine** 24.0+ & **Docker Compose v2**
- Minimum System Requirements: 4 CPU Cores, 8 GB RAM

### 2. Clone & Configure Environment
```bash
git clone https://github.com/VishalDhariwal/CartPilot.git
cd CartPilot
cp .env.example .env
```

Ensure `.env` contains your Gemini or OpenAI API key (for conversational copilot analytics; simulated bypass is enabled by default for payments):
```ini
GEMINI_API_KEY=your_gemini_api_key_here
BYPASS_RAZORPAY=true
TYPESENSE_API_KEY=cartpilot_typesense_secret_key_2026
```

### 3. Launch the Stack
Execute a single command to start the entire infrastructure mesh:
```bash
docker compose up -d
```

### 4. Verify System Health
Check that all 16 containers report healthy:
```bash
docker compose ps
```

You should see:
```text
NAME                    SERVICE              STATUS                    PORTS
cartpilot-gateway       gateway              Up                        0.0.0.0:8000->8000/tcp
cartpilot-identity      identity             Up (healthy)              8000-8009/tcp
cartpilot-storeops      storeops             Up (healthy)              8000-8009/tcp
cartpilot-market        market               Up (healthy)              8000-8009/tcp
cartpilot-copilot       copilot              Up (healthy)              8000-8009/tcp
cartpilot-catalog       catalog              Up (healthy)              0.0.0.0:8005->8005/tcp
cartpilot-inventory     inventory            Up (healthy)              0.0.0.0:8006->8006/tcp
cartpilot-pos           pos                  Up (healthy)              0.0.0.0:8007->8007/tcp
cartpilot-orders        orders               Up (healthy)              0.0.0.0:8008->8008/tcp
cartpilot-procurement   procurement          Up (healthy)              0.0.0.0:8009->8009/tcp
cartpilot-worker        worker               Up (healthy)              8000-8009/tcp
cartpilot-merchant      cartpilot-merchant   Up (healthy)              8000-8009/tcp
cartpilot-kafka         kafka                Up (healthy)              0.0.0.0:9092->9092/tcp
cartpilot-db            db                   Up (healthy)              0.0.0.0:5432->5432/tcp
cartpilot-redis         redis                Up (healthy)              0.0.0.0:6379->6379/tcp
cartpilot-typesense     typesense            Up (healthy)              0.0.0.0:8108->8108/tcp
```

### 5. Access Live Services

| Portal | URL | Credentials / Notes |
|---|---|---|
| **Store Operations Cockpit** | [http://localhost:8000/store-admin/](http://localhost:8000/store-admin/) | Owner / Manager Dashboard & Shift Management |
| **Kirana Smart POS** | [http://localhost:8000/store-admin/pos](http://localhost:8000/store-admin/pos) | Counter Checkout with Hands-Free Voice & F2 shortcut |
| **Shopper Storefront** | [http://localhost:8000/market/](http://localhost:8000/market/) | Hyperlocal Grocery Catalog with Recipe Discovery |
| **Universal Search Page** | [http://localhost:8000/search](http://localhost:8000/search) | Instant Typesense Hybrid Search with Recipe Banners |
| **FastMCP Agent Endpoint** | [http://localhost:8000/mcp](http://localhost:8000/mcp) | Model Context Protocol for Claude / Cursor / GPT |
| **Gateway Healthcheck** | [http://localhost:8000/healthz](http://localhost:8000/healthz) | Returns gateway status and route readiness |

---

## 🔌 Connecting Autonomous AI Agents (FastMCP)

CartPilot is an AI-native commerce platform implementing the open **Model Context Protocol (FastMCP)**. Autonomous agents can browse inventory, verify stock, create carts within customer-approved spend caps, and initiate checkout.

### Claude Desktop Configuration
Add CartPilot to your Claude Desktop configuration (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS or `%APPDATA%\Claude\claude_desktop_config.json` on Windows):

```json
{
  "mcpServers": {
    "cartpilot": {
      "command": "/ABSOLUTE/PATH/TO/CartPilot/venv/bin/python",
      "args": [
        "-m",
        "cartpilot_common.mcp_server"
      ],
      "env": {
        "PYTHONPATH": "/ABSOLUTE/PATH/TO/CartPilot/packages/cartpilot_common:/ABSOLUTE/PATH/TO/CartPilot",
        "DATABASE_URL": "postgresql://svc_market:svc_market_secret_pass@localhost:5432/cartpilot"
      }
    }
  }
}
```

Once connected, Claude can natively execute tools:
- `search_catalog(query="biryani", max_price_paise=100000)`: Finds items matching queries and recipe bundles.
- `propose_cart(query="groceries for dinner", spend_cap_paise=50000)`: Builds guaranteed-budget baskets.
- `checkout(cart_id="...")`: Generates cryptographic mandates and payment links.

---

## 🔒 Security, Multi-Tenancy & Compliance

1. **PostgreSQL Row-Level Security (RLS)**:
   Every query executed across any domain microservice runs within an explicit PostgreSQL session variable (`app.current_tenant_id` and `app.current_store_id`). Multi-tenant data leaks are physically blocked at the database storage engine layer.
2. **Universal Idempotency**:
   All state-mutating endpoints (`/pos/sales`, `/orders/checkout`, `/inventory/movement`) accept an `X-Idempotency-Key` header. Requests are deduplicated in Redis and PostgreSQL using atomic locks, guaranteeing zero duplicate payments or inventory deductions.
3. **Cryptographic Context Signatures**:
   The API gateway and Identity service sign all verified session tokens into an `X-CP-Ctx` HMAC-SHA256 signature, ensuring tamper-proof authorization propagation between microservices.
4. **Immutable Audit Ledger**:
   Stock movements, price overrides, and cash drawer actions are appended to a tamper-evident SHA-256 hash-chained audit log where each entry incorporates the cryptographic hash of its predecessor.
5. **Zero-PII Access Logging**:
   All HTTP logs are emitted as structured JSON with automatic masking of customer phone numbers, addresses, and payment tokens.

---

## 🧪 Automated Verification & Testing Suite

CartPilot is backed by a comprehensive automated test harness covering financial calculations, mandate chains, RLS tenant isolation, and stock reconciliation:

```bash
# 1. Run unit & mandate lifecycle tests
DATABASE_URL="" pytest tests/test_audit_hash_chain.py tests/test_mandate_lifecycle.py tests/test_resolution_lifecycle.py

# 2. Run AST SQL security validator tests
pytest tests/copilot/test_validator.py tests/copilot/test_metadata_matches_views.py

# 3. Run full end-to-end integration suite
pytest
```

---

## 📄 License

CartPilot is distributed under the **[MIT License](LICENSE)**. Built for modern, high-trust retail and autonomous commerce.
