# 🛒 CartPilot: Enterprise Agentic Commerce & Autonomous StoreOS

[![Docker Compose](https://img.shields.io/badge/Docker_Compose-16_Services_Healthy-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.110+-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16_RLS_Multi--Tenant-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Traefik](https://img.shields.io/badge/Gateway-Traefik_v3.1-24A1C1?logo=traefik&logoColor=white)](https://traefik.io)
[![Model Context Protocol](https://img.shields.io/badge/MCP-FastMCP_Autonomous_Agent-8A2BE2)](packages/cartpilot_common/cartpilot_common/mcp_server.py)
[![React 18](https://img.shields.io/badge/Frontend-React_18_TypeScript_Tailwind-61DAFB?logo=react&logoColor=black)](cartpilot-merchant/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **CartPilot** is an end-to-end, multi-tenant agentic commerce platform and autonomous store operating system. It powers everyday kirana, retail, and enterprise supermarket operations with deterministic policy guardrails, cryptographic transaction mandates, lead-time-aware inventory intelligence, a 4-tier neural recommendation engine, and native Model Context Protocol (MCP) agent discovery.

---

## 📑 Table of Contents

1. [System Architecture](#-system-architecture)
2. [Microservices Overview](#-microservices-overview)
3. [Key Capabilities & Modules](#-key-capabilities--modules)
   - [Lead-Time-Aware Inventory Stockout & Replenishment Intelligence](#1-lead-time-aware-inventory-stockout--replenishment-intelligence)
   - [Standardized 5-Action Operations Engine ("Needs You Now")](#2-standardized-5-action-operations-engine-needs-you-now)
   - [Cryptographic Mandate Chain & Immutable Audit Ledger](#3-cryptographic-mandate-chain--immutable-audit-ledger)
   - [4-Tier Hybrid Recommendation Engine](#4-4-tier-hybrid-recommendation-engine)
   - [Autonomous MCP Shopping Agent & UCP Discovery](#5-autonomous-mcp-shopping-agent--ucp-discovery)
   - [Ask CartPilot (Natural Language Text-to-SQL Copilot)](#6-ask-cartpilot-natural-language-text-to-sql-copilot)
4. [Multi-Tenancy & Security Architecture](#-multi-tenancy--security-architecture)
5. [Repository Structure](#-repository-structure)
6. [Quickstart Guide (Docker Compose)](#-quickstart-guide-docker-compose)
7. [Local Development (Without Docker)](#-local-development-without-docker)
8. [Connecting AI Agents (Claude Desktop & Cursor FastMCP)](#-connecting-ai-agents-claude-desktop--cursor-fastmcp)
9. [Automated Testing Suite](#-automated-testing-suite)
10. [License](#-license)

---

## 🏛️ System Architecture

CartPilot runs as an **event-driven, distributed microservices mesh** fronted by a **Traefik v3.1 reverse-proxy gateway**. Each microservice owns its business domain, database schema, and operational lifecycle, communicating via synchronous internal APIs with HMAC-signed tenant context or asynchronously via PostgreSQL Outbox tables and Redis 7 Streams.

```mermaid
flowchart TD
    subgraph Clients["Shoppers, Merchants & Autonomous Agents"]
        WebShopper["🌐 Shopper Web Storefront"]
        StoreAdmin["📱 Store Operations & POS (PWA)"]
        MCPAgent["🤖 AI Agents (Claude / Cursor / GPT)"]
    end

    subgraph Ingress["API Gateway & Reverse Proxy"]
        Traefik["🚪 Traefik v3.1 Gateway (:8000)\n• Dynamic Routing & Rate Limiting\n• Request ID Injection\n• Context Signature Verification"]
    end

    Clients -->|HTTP / SSE / WebSocket| Traefik

    subgraph Services["Domain Microservices (Isolated Schemas & Logins)"]
        Identity["🔐 Identity (:8001)\nAuth, Tokens, Tenancy, Signed Ctx"]
        StoreOps["📊 StoreOps (:8002)\nCockpit, Today Brief, Cash Drawer, Shifts"]
        Market["🛍️ Market (:8003)\nDiscovery, Search, MCP Server, Ratings"]
        Copilot["💬 Copilot (:8004)\nAsk CartPilot, Text-to-SQL, AST Validator"]
        Catalog["📦 Catalog (:8005)\nMaster Products, SKUs, Pricing, CSV Ingest"]
        Inventory["📈 Inventory (:8006)\nSingle Stock Writer, FEFO, Lot Tracking"]
        POS["💳 POS (:8007)\nBarcode Scanning, Loose Goods, Offline Sync"]
        Orders["🛒 Orders (:8008)\nOrder State Machine, Razorpay Webhooks"]
        Procurement["🚚 Procurement (:8009)\nSuppliers, POs, GRN Receiving, Dues Ledger"]
    end

    Traefik -->|ForwardAuth & /api/identity| Identity
    Traefik -->|/api/stores/*/today, /api/money| StoreOps
    Traefik -->|/api/market, /mcp, /.well-known/ucp| Market
    Traefik -->|/api/copilot| Copilot
    Traefik -->|/api/catalog, /api/products| Catalog
    Traefik -->|/api/inventory, /api/stock| Inventory
    Traefik -->|/api/pos| POS
    Traefik -->|/api/orders, /api/webhook| Orders
    Traefik -->|/api/procurement, /api/suppliers| Procurement

    subgraph DataPlane["Data & Storage Infrastructure"]
        Postgres[("🐘 PostgreSQL 16 (RLS Multi-Tenant)\nSeparate Schemas & Least-Privilege Logins")]
        Redis[("⚡ Redis 7\nService Bus, Streams & Distributed Locks")]
        Typesense[("⚡ Typesense 27.1\nSub-5ms Typo-Tolerant Search")]
    end

    Services --> Postgres
    Services --> Redis
    Market --> Typesense

    subgraph AsyncWorkers["Background Worker Subsystem"]
        Workers["⚙️ CartPilot Workers\n• Outbox Event Dispatcher\n• Inventory Consumer & Reconcile\n• Reservation Expiry\n• Autonomous Ops Scans"]
    end

    Postgres -.->|Transactional Outbox| Workers
    Workers -.->|Redis Streams| Services
```

---

## 🧩 Microservices Overview

All services run from a single unified container image (`cartpilot:dev`) parameterized at boot time via the `CP_SERVICE` environment variable:

| Service | Port | Primary Schema | Domain & Responsibilities |
|---|---|---|---|
| **`gateway`** | `8000` | — | Traefik v3.1 reverse-proxy. Handles SSL termination, CORS, rate-limiting, and forwards auth to Identity. |
| **`identity`** | `8001` | `identity` | Staff authentication, customer OTP logins, JWT verification, tenant & store lifecycle, customer addresses, and HMAC-SHA256 request context signing. |
| **`storeops`** | `8002` | `storeops` | Store manager cockpit, daily "Today" brief, cash drawer management, shift opening/closing, staff activity, and approvals bell. |
| **`market`** | `8003` | `market` | Public shopper marketplace, store discovery, instant product search, AI shopping assistant chat, MCP server, and customer ratings. |
| **`copilot`** | `8004` | `copilot` | "Ask CartPilot" natural-language conversational analytics, read-only PostgreSQL query generation with AST validation and strict data isolation. |
| **`catalog`** | `8005` | `catalog` | Master product catalog, store-specific SKUs, barcode validation, category hierarchy, tiered pricing, and CSV bulk import engine. |
| **`inventory`** | `8006` | `inventory` | **Authoritative single-writer of stock movements** (`record_movement`), cryptographic hash-chained stock ledger, FEFO lot tracking, stock adjustments, and cycle counting. |
| **`pos`** | `8007` | `pos` | Kirana counter point-of-sale, rapid barcode scanning, loose weight calculations, receipt generation, and offline bill sync. |
| **`orders`** | `8008` | `orders` | Online customer orders, multi-step order lifecycle state machine, Razorpay webhook payment reconciliation, and dispute refunds. |
| **`procurement`** | `8009` | `procurement` | Supplier directory, purchase orders (PO), Goods Receipt Notes (GRN), lot-level receiving, and supplier dues ledger. |
| **`worker`** | — | — | Long-running background jobs: outbox event dispatcher, inventory consumer, automated reconciliation, reservation TTL cleanup, and autonomous growth cycles. |
| **`cartpilot-merchant`** | `3000` / `8000` | — | Unified Single Page Application (React 18 + Vite + Tailwind CSS + Lucide Icons) serving Store Admin, Kirana POS, and Shopper Marketplace. |

---

## ⚡ Key Capabilities & Modules

### 1. Lead-Time-Aware Inventory Stockout & Replenishment Intelligence

Unlike naive fixed-day thresholds, CartPilot features an enterprise, rule-based inventory intelligence engine (`services/storeops/inventory/`):

- **Sellable Available Stock Calculation**:
  $$\text{Available Stock} = \text{On Hand} - \text{Reserved} - \text{Blocked (Damaged / Expired)}$$
- **Weighted Historical Demand Forecasting**:
  $$\text{Forecast Daily Demand} = (0.5 \times \text{ADS}_7) + (0.3 \times \text{ADS}_{14}) + (0.2 \times \text{ADS}_{28})$$
  *(Handles stockout periods and prevents treating zero availability as zero customer demand).*
- **Supplier Lead Time & Safety Stock Calculation**:
  $$\text{Lead-Time Demand} = \text{Forecast Daily Demand} \times \text{Supplier Lead Time (Days)}$$
  $$\text{Safety Stock} = \text{Forecast Daily Demand} \times \text{Safety Buffer (Days)}$$
  $$\text{Reorder Point} = \text{Lead-Time Demand} + \text{Safety Stock}$$
- **Effective Inventory Position**:
  $$\text{Inventory Position} = \text{Available Stock} + \text{Confirmed Incoming PO Stock} - \text{Unfulfilled Demand}$$
- **3-Tier Risk Hierarchy**:
  1. `CRITICAL_STOCKOUT_RISK`: Projected available stock reaches zero before replenishment arrives.
  2. `REORDER_REQUIRED`: Inventory Position $\le$ Reorder Point.
  3. `RUNNING_OUT_SOON`: Projected Days of Supply falls below safety threshold (default: 5 days).
- **1-Click Purchase Order Generation**: Direct creation of supplier drafts from low-stock alerts with pre-calculated replenishment quantities.

---

### 2. Standardized 5-Action Operations Engine ("Needs You Now")

CartPilot standardizes all store-level tasks and alerts into 5 actionable, uncluttered tags:

| Action Tag | Color Token | Scenarios & Functional Destinations |
|---|---|---|
| **`View`** | Slate / Indigo | Uncollected orders, stock status, completed counter bills, shift summaries |
| **`Resolve`** | Amber / Orange | Customer complaints, missing or damaged delivery items, stock discrepancy disputes |
| **`Approve`** | Emerald / Green | Pending customer refunds, price change proposals, stock write-off audits |
| **`Buy`** | Blue / Cyan | Low-stock items, critical replenishment candidates, shopping list restocks |
| **`Pay`** | Rose / Red | Overdue supplier invoices, pending distributor balances, payout obligations |

---

### 3. Cryptographic Mandate Chain & Immutable Audit Ledger

Every transaction processed by autonomous agents or web shoppers produces a mathematically verifiable, tamper-evident audit record:

$$\text{Intent Mandate} \xrightarrow{\text{Policy Evaluation}} \text{Cart Mandate} \xrightarrow{\text{Razorpay Link}} \text{Payment Mandate} \xrightarrow{\text{Webhook}} \text{Settlement}$$

- **SHA-256 Hash Chain**: Each audit record contains `hash = SHA256(prev_hash + ref_type + ref_id + event + detail + timestamp)`. Any unauthorized database row modification invalidates the cryptographic chain.
- **Automated Verification**: Built-in verification engine (`cartpilot_common.engine.audit_verifier`) validates timeline integrity on demand.

---

### 4. 4-Tier Hybrid Recommendation Engine

CartPilot maximizes merchant revenue without violating customer trust or spend caps:

```
┌─────────────────────────────────────────────────────────────┐
│ Tier 4: Business Velocity & Guardrails (Stock gating, 1.35x)│
├─────────────────────────────────────────────────────────────┤
│ Tier 3: Dense Semantic Vector Matching (all-MiniLM-L6-v2)   │
├─────────────────────────────────────────────────────────────┤
│ Tier 2: Behavioral Item2Vec Neural Embeddings (Skip-Gram)   │
├─────────────────────────────────────────────────────────────┤
│ Tier 1: Cold-Start Priors & Category Compatibility Graph    │
└─────────────────────────────────────────────────────────────┘
```

- **Cold-Start Priors**: Curated category pairing rules (e.g., *Chips & Dips*, *Tea & Biscuits*) that function before transaction history exists.
- **Item2Vec Neural Embeddings**: Pure NumPy Skip-Gram neural network with negative sampling trained incrementally on confirmed multi-item shopping carts.
- **Deterministic Policy Guardrails**:
  - Hard spend cap enforcement (paise-level accuracy).
  - Prohibited category exclusion.
  - Price-fit ratios to prevent proposing items exceeding remaining budget.

---

### 5. Autonomous MCP Shopping Agent & UCP Discovery

CartPilot implements the open **Model Context Protocol (MCP)** via FastMCP, allowing AI agents (Claude Desktop, Cursor, Custom AutoGPTs) to shop natively:

- **Available MCP Tools**:
  - `search_catalog(query, category, max_price_paise)`
  - `get_product(sku)`
  - `propose_cart(query, spend_cap_paise)`
  - `get_upsell_suggestions(cart_id)`
  - `checkout(cart_id)`
  - `get_order_audit_trail(order_id)`
- **Universal Commerce Protocol (UCP)**:
  Exposes `GET /.well-known/ucp` and `GET /llms.txt` for autonomous agent discovery, capabilities declaration, and merchant profiles.

---

### 6. Ask CartPilot (Natural Language Text-to-SQL Copilot)

Store owners can query their store performance using conversational English or Hindi:
- *"Which products had the highest sales velocity this week?"*
- *"Show me suppliers with overdue balances above ₹50,000."*
- **AST Security Guard**: Queries are parsed with SQLGlot, validated against allowed read-only schema views, enforced with tenant isolation filters, and executed under a strict, non-privileged database user (`svc_copilot`).

---

## 🔒 Multi-Tenancy & Security Architecture

1. **PostgreSQL Row-Level Security (RLS)**:
   Every table is secured with PostgreSQL RLS policies ensuring each store and tenant can only access their own data:
   ```sql
   ALTER TABLE store_products ENABLE ROW LEVEL SECURITY;
   CREATE POLICY tenant_isolation_policy ON store_products
       USING (tenant_id = current_setting('app.current_tenant_id', true));
   ```
2. **HMAC-SHA256 Signed Tenant Context**:
   The Identity service cryptographically signs request context (`tenant_id`, `store_id`, `user_id`, `role`) into an `X-CP-Ctx` header. Services verify this header before executing transactions.
3. **Database Role Segregation**:
   Each microservice uses a unique database login credentials (`svc_catalog`, `svc_inventory`, `svc_orders`, etc.) with zero permissions on schemas outside its domain.
4. **Zero-PII Access Logging**:
   All HTTP requests emit standardized, single-line JSON logs with masked identifiers and strict zero-PII compliance.

---

## 📂 Repository Structure

```
CartPilot/
├── packages/
│   └── cartpilot_common/           # Core shared library (editable pip package)
│       └── cartpilot_common/
│           ├── auth.py             # JWT authentication & store/customer context
│           ├── db.py               # Tenant connection pools & RLS context setter
│           ├── errors.py           # Standard PlatformError hierarchy & exception handlers
│           ├── ids.py              # Cryptographic KSUID / prefixed ID generator
│           ├── pricing.py          # Authoritative paise/rupee arithmetic
│           ├── availability.py     # Real-time stock availability formulas
│           ├── mcp_server.py       # FastMCP Buyer & Merchant tools
│           ├── engine/             # Mandate lifecycle, guardrails, & payment engine
│           ├── agents/             # BuyerGraph, GrowthAgent, RecoveryAgent
│           ├── recommendations/    # 4-tier hybrid recommender & Item2Vec
│           ├── integrations/       # Razorpay client & DummyJSON sync
│           └── jobs/               # Offline recsys indexing & recovery scanners
│
├── services/                       # Distributed microservices
│   ├── catalog/                    # Port 8005: Master catalog, SKUs, CSV imports
│   ├── copilot/                    # Port 8004: Text-to-SQL conversational engine
│   ├── identity/                   # Port 8001: Auth, JWTs, tenants, staff, customers
│   ├── inventory/                  # Port 8006: Authoritative stock movements & FEFO
│   ├── legacy/                     # Compatibility routes for legacy API profiles
│   ├── market/                     # Port 8003: Public storefront, MCP server, search
│   ├── orders/                     # Port 8008: Online orders & Razorpay webhooks
│   ├── pos/                        # Port 8007: Retail point-of-sale & billing
│   ├── procurement/                # Port 8009: Suppliers, purchase orders, receiving
│   ├── storeops/                   # Port 8002: Store cockpit, Today brief, cash drawer
│   └── workers/                    # Background event dispatcher, reconcile, scans
│
├── cartpilot-merchant/             # Unified React 18 + Vite + Tailwind SPA
│   ├── client/src/
│   │   ├── pages/
│   │   │   ├── store-admin/        # Today cockpit, Inventory, Orders, POs, POS, Money
│   │   │   ├── buyer/              # Shopper marketplace & conversational buyer UI
│   │   │   └── Home.tsx            # Global navigation & audit ledger
│   │   └── components/             # ApprovalsBell, StatusBadges, ActionTags
│   ├── package.json
│   └── vite.config.ts
│
├── ops/                            # Database migrations, seed scripts, & verification
├── tests/                          # Automated Pytest suite (unit, integration, e2e)
├── docs/                           # Architecture specifications (Specs 00 to 17)
├── docker-compose.yml              # Multi-container orchestration (16 services)
├── Dockerfile                      # Multi-stage production container build
├── entrypoint.py                   # Unified single-image service entrypoint
├── requirements.txt                # Python dependencies
└── README.md                       # Master documentation
```

---

## 🚀 Quickstart Guide (Docker Compose)

### 1. Prerequisites
- **Docker Engine** 24.0+ & **Docker Compose v2**
- **Google Gemini API Key** (or OpenAI Key)

### 2. Configure Environment
Clone the repository and copy the example environment template:
```bash
git clone https://github.com/VishalDhariwal/CartPilot.git
cd CartPilot
cp .env.example .env
```
Edit `.env` and supply your Gemini API key (or leave Razorpay bypass enabled for local simulated testing):
```ini
GEMINI_API_KEY=your_gemini_api_key_here
BYPASS_RAZORPAY=true
```

### 3. Build & Launch the Complete Stack
Run a single command to start all 16 microservices, gateway, database, Redis, and Typesense:
```bash
docker compose up -d
```

### 4. Verify System Health
Check that all containers report healthy:
```bash
docker compose ps
```
You should see:
```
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
cartpilot-db            db                   Up (healthy)              0.0.0.0:5432->5432/tcp
cartpilot-redis         redis                Up (healthy)              0.0.0.0:6379->6379/tcp
cartpilot-typesense     typesense            Up (healthy)              0.0.0.0:8108->8108/tcp
```

### 5. Access the Platform
- **Store Operations Cockpit**: [http://localhost:8000/store-admin/](http://localhost:8000/store-admin/)
- **Shopper Marketplace**: [http://localhost:8000/market/](http://localhost:8000/market/)
- **Gateway Healthcheck**: [http://localhost:8000/healthz](http://localhost:8000/healthz)
- **FastMCP Server**: [http://localhost:8000/mcp](http://localhost:8000/mcp)
- **Universal Commerce Protocol**: [http://localhost:8000/.well-known/ucp](http://localhost:8000/.well-known/ucp)

---

## 💻 Local Development (Without Docker)

If you prefer to run services individually on bare metal:

### 1. Python Virtual Environment
```bash
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
pip install -e packages/cartpilot_common
```

### 2. Run Any Service via the Unified Entrypoint
You can start any microservice using `entrypoint.py`:
```bash
# Start Identity service (port 8001)
CP_SERVICE=identity python3 entrypoint.py

# Start StoreOps service (port 8002)
CP_SERVICE=storeops python3 entrypoint.py

# Start Catalog service (port 8005)
CP_SERVICE=catalog python3 entrypoint.py

# Start Inventory service (port 8006)
CP_SERVICE=inventory python3 entrypoint.py

# Start Background Worker
CP_SERVICE=worker python3 entrypoint.py
```

### 3. Start Frontend Development Server
```bash
cd cartpilot-merchant
npm install
npm run dev
```

---

## 🔌 Connecting AI Agents (Claude Desktop & Cursor FastMCP)

Connect Claude Desktop or Cursor to shop autonomously inside CartPilot via FastMCP:

### Claude Desktop Configuration
Open your Claude Desktop config file:
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

Add the CartPilot FastMCP server:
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
Restart Claude Desktop. You will see CartPilot's tools (`search_catalog`, `propose_cart`, `checkout`) ready to use!

---

## 🧪 Automated Testing Suite

CartPilot maintains a comprehensive test suite covering guardrails, mandate hash chains, resolution flows, and recommender systems:

```bash
# Run unit & mandate lifecycle tests
DATABASE_URL="" pytest tests/test_audit_hash_chain.py tests/test_mandate_lifecycle.py tests/test_resolution_lifecycle.py

# Run copilot query validation tests
pytest tests/copilot/test_validator.py tests/copilot/test_metadata_matches_views.py

# Run all test suites
pytest
```

---

## 📜 License

CartPilot is open-source software distributed under the **[MIT License](LICENSE)**. Built with ❤️ for explainable, high-trust agentic commerce.
