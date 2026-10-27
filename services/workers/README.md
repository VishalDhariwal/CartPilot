# CartPilot Workers & Event Pipeline (`services/workers/`)

**Architecture:** Spec 16 §5 & Track 4.

## Overview
`services/workers/` contains CartPilot's asynchronous event pipeline, outbox dispatcher, and background job workers:
1. **Dispatcher (`dispatcher.py`):** Scans `identity.outbox`, `core.outbox`, and `market.outbox` in batches of 200 with `FOR UPDATE SKIP LOCKED`. Publishes events to Redis Streams (`cp.events`) and marks outbox rows dispatched.
2. **Consumer Framework (`consumer.py`):** Generic Redis Streams consumer with consumer groups (`XREADGROUP`), database idempotency (`platform.event_consumers`), and Dead Letter Queue (`cp.dlq`) routing after 5 failed attempts.
3. **Market Indexer (`market_indexer.py`):** Consumes `store.updated`, `store.status_changed`, `listing.snapshot`, `listing.removed`, and `order.completed` to update `market.listing_search`, `market.store_directory`, and `market.ratable_orders` with < 3s latency.
4. **Notifier (`notifier.py`):** Consumes `order.placed`, `order.status_changed`, `order.completed`, `order_issue.created`, and `approval.*` to dispatch Web Push notifications to store staff.
5. **Core Worker (`core_worker.py`):** Executes periodic business background loops:
   - Reservation expiry (every 30s)
   - Scheduled Ops Agent scans (every 60s)
   - Markdown reversions (every 60s)
   - Nightly inventory reconciliation (every 24h)
   - Catalog embeddings training (daily)
6. **Unified Runner (`main.py`):** Can execute all worker loops concurrently under `CP_SERVICE=worker`, or individual worker loops (`worker-dispatcher`, `worker-core`, `worker-market`, `worker-notifier`).

All workers record heartbeats and health metrics in `platform.worker_heartbeats`.
