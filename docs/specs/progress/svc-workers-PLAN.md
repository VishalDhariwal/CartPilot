# Track 4: Workers Migration Plan

**Date:** 2026-10-25  
**Service:** `workers` (`services/workers/`)  
**Container Names:** `cartpilot-worker` (or individual `worker-dispatcher`, `worker-core`, `worker-market`, `worker-notifier`)  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  

---

## 1. Objectives & Scope

1. **Decouple Background Loops:**
   - Migrate background tasks from `backend/workers/` to a structured, modular `services/workers/` package.
   - Eliminate all background loops from API processes.
2. **Build the Event Pipeline (Spec 16 §5.1, §5.2):**
   - **Outbox Dispatcher (`dispatcher.py`):** Reads from `identity.outbox`, `core.outbox`, and `market.outbox` via `FOR UPDATE SKIP LOCKED` and publishes to Redis Streams (`cp.<topic>`).
   - **Consumer Framework (`consumer.py`):** Consumer group management (`XGROUP`, `XREADGROUP`, `XACK`), idempotent processing recorded in `platform.event_consumers(consumer, event_id)` in the same DB transaction, retry tracking, and Dead Letter Queue (`cp.dlq`) routing after 5 failures.
   - **Market Indexer (`market_indexer.py`):** Consumes `store.updated`, `store.status_changed`, `listing.snapshot`, `listing.removed`, and `order.completed` to update `market.listing_search`, `market.store_directory`, and `market.ratable_orders` within the 3s latency SLA.
   - **Notifier (`notifier.py`):** Consumes `order.placed`, `order.status_changed`, `order.completed`, `order_issue.created`, `approval.requested`, and `approval.decided` to dispatch Web Push notifications.
   - **Core Worker (`core_worker.py`):** Periodically runs reservation expiry (30s), ops scans (60s), markdown reversions (60s), nightly inventory reconciliation (24h), and recommendation embeddings training.
3. **Heartbeat & Observability:**
   - Every worker reports its heartbeat and health metrics to `platform.worker_heartbeats`.
   - Update `bootstrap.sh status` to display:
     - Worker heartbeats (`dispatcher`, `core_worker`, `market_indexer`, `notifier`).
     - Outbox lag across `identity.outbox`, `core.outbox`, and `market.outbox`.
     - Dead Letter Queue (`cp.dlq`) message count.
4. **Single Image Architecture:**
   - Zero per-service Dockerfiles; runs via `CP_SERVICE=worker` or `CP_SERVICE=worker-<name>` through root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py).

---

## 2. Database Permissions & Roles

Per Spec 16 §3.3:
- `svc_worker_core`: worker role for core jobs (reservation expiry, reconcile, ops scans, core outbox).
- `svc_worker_market`: worker role for market indexing (`market.*` read models).
- `svc_monolith`: fallback wide-access role while transition is ongoing.
- Verify `platform.worker_heartbeats` and `platform.event_consumers` have `GRANT ALL` to worker roles and `svc_monolith`.

---

## 3. Implementation Steps

1. **Step 1: Check Database Grants & Heartbeat / Consumer Table Setup:**
   - Ensure `platform.worker_heartbeats` and `platform.event_consumers` are granted to `svc_worker_core`, `svc_worker_market`, `svc_monolith`.
   - Create migration `015_worker_platform_grants.sql` if required.
2. **Step 2: Create Package `services/workers/`:**
   - `pyproject.toml`, `README.md`.
   - `config.py`: Environment configuration (Redis URL, DB URLs, poll intervals).
   - `base.py`: Signal handlers, heartbeat management, Redis connection pooling.
   - `consumer.py`: Generic stream consumer with `platform.event_consumers` idempotency and DLQ handling.
   - `dispatcher.py`: Multi-schema outbox reader (`identity.outbox`, `core.outbox`, `market.outbox`) publishing to Redis Streams.
   - `market_indexer.py`: Redis stream consumer updating `market.listing_search`, `market.store_directory`, and `market.ratable_orders`.
   - `core_worker.py`: Background scheduler for reservation expiry, markdowns, ops scans, reconciliation, embeddings.
   - `notifier.py`: Redis stream consumer for order and alert web push notifications.
   - `main.py` / `worker.py`: Unified worker running all tasks concurrently when `CP_SERVICE=worker`.
3. **Step 3: Update `entrypoint.py` & `docker-compose.yml`:**
   - Ensure `entrypoint.py` dispatches `services/workers` cleanly for `worker`, `worker-dispatcher`, `worker-core`, `worker-market`, `worker-notifier`.
   - Update `docker-compose.yml` worker healthcheck to verify heartbeat.
4. **Step 4: Update Control Plane (`bootstrap.sh`):**
   - Update `cmd_status` in [`bootstrap.sh`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/bootstrap.sh) to query worker heartbeats, outbox lag across schemas, and Redis DLQ size.
5. **Step 5: Verification Suite (10 Assertions):**
   - Assertion 1: Worker Heartbeats recorded in `platform.worker_heartbeats`.
   - Assertion 2: Multi-schema outbox emission (`identity.outbox`, `core.outbox`, `market.outbox`).
   - Assertion 3: Dispatcher publishes events from outbox to Redis Streams `cp.events`.
   - Assertion 4: Consumer idempotency via `platform.event_consumers` (redelivery ignored).
   - Assertion 5: Dead Letter Queue (DLQ) routing after 5 failed attempts (`cp.dlq`).
   - Assertion 6: Market Indexer consumes `store.updated` -> `market.store_directory` updated.
   - Assertion 7: Market Indexer consumes `listing.snapshot` -> `market.listing_search` updated.
   - Assertion 8: Reservation Expiry releases expired reservation.
   - Assertion 9: Reconcile job executes cleanly across stores.
   - Assertion 10: Notifier handles `order.placed` event.
6. **Step 6: Standard Checks & Final Documentation:**
   - Compileall, tsc, doctor, check_routes.
   - Update `SERVICES_STATUS.md` and create `svc-workers-REPORT.md`.
