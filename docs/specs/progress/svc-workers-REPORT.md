# Track 4: Workers & Event Pipeline Migration Report

**Date:** 2026-10-25  
**Service:** `worker` (`services/workers/`)  
**Container Role:** `svc_worker_core` & `svc_worker_market`  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/entrypoint.py)  
**Status:** **COMPLETED & VERIFIED**  

---

## 1. Executive Summary

Track 4 decoupled all asynchronous background execution, outbox dispatching, and event-driven pipeline consumers into a dedicated background service package `services/workers/`.

The event pipeline now bridges transactional multi-tenant SQL operations across `identity.outbox`, `core.outbox`, and `market.outbox` into Redis Streams (`cp.events`), processing them via idempotent consumer groups with automatic Dead Letter Queue (`cp.dlq`) routing and keeping public read models updated within the <3s SLA.

### Core Architectural Guarantees Achieved:
1. **Multi-Schema Outbox Dispatcher:** Reads transactionally from `identity.outbox`, `core.outbox`, and `market.outbox` using `FOR UPDATE SKIP LOCKED`, handles schema asymmetries (`aggregate_type` vs `tenant_id, store_id, event_version`), and publishes standardized payloads to Redis stream `cp.events`.
2. **Idempotency & Consumer Tracking:** Built into `StreamConsumer` via `platform.event_consumers` (`consumer_group`, `event_id`, `status`, `processed_at`). Re-delivered events are detected and skipped with zero double-processing.
3. **Dead Letter Queue (DLQ):** Messages exceeding 5 failure attempts are automatically removed from the active consumer group and routed to `cp.dlq` with full diagnostic metadata (`error`, `failed_attempts`, `moved_to_dlq_at`).
4. **Market Indexer Read Models:** Consumes `store.*`, `listing.*`, and `order.completed` events and writes directly to `market.store_directory`, `market.listing_search`, and `market.ratable_orders` without touching `core` tables, ensuring the <3s latency SLA.
5. **Web Push Notifier Worker:** Consumes `order.*`, `order_issue.*`, and `approval.*` stream events and formats actionable notifications for merchant mobile/PWA push subscriptions.
6. **Core Periodic Worker:** Manages reservation expiry releases (`FOR UPDATE SKIP LOCKED`), operations scanning, markdown rollbacks, and scheduled inventory reconciliations.
7. **Heartbeat & Monitoring Observability:** Workers periodically update `platform.worker_heartbeats` (`worker_name`, `last_heartbeat`, `status`). `./bootstrap.sh status` displays per-worker heartbeat freshness, outbox lag categorized by schema, and DLQ message count.

---

## 2. Directory Structure & Files Created

```
services/workers/
├── pyproject.toml               # Package definition (v0.1.0)
├── README.md                    # Architecture & Event Pipeline documentation
├── config.py                    # Worker settings (Redis URLs, stream names, batch sizes, intervals)
├── base.py                      # Signal handling, record_heartbeat(), Redis connection helpers
├── consumer.py                  # Generic stream consumer group processor with DLQ & idempotency
├── dispatcher.py                # Multi-schema outbox polling (identity/core/market) -> Redis streams
├── market_indexer.py            # Stream consumer maintaining market read models (<3s SLA)
├── notifier.py                  # Stream consumer dispatching Web Push alerts
├── core_worker.py               # Periodic tasks (reservation expiry, ops scan, markdowns, reconciliations)
├── main.py                      # Multi-threaded worker supervisor (runs all workers concurrently)
├── worker.py                    # CLI alias for main.py
├── worker_dispatcher.py         # Standalone outbox dispatcher runner
├── worker_core.py               # Standalone core worker runner
├── worker_market.py             # Standalone market indexer runner
└── worker_notifier.py           # Standalone notifier runner
```

### Shared Common Package & Backend Updates:
- **`packages/cartpilot_common/cartpilot_common/outbox.py`**:
  - Enhanced `emit()` to support both `core.outbox` columns (`aggregate_type, aggregate_id`) and `identity.outbox`/`market.outbox` columns (`tenant_id, store_id, event_version`).
- **`backend/workers/run.py`**:
  - Re-routed `run_worker_loop()` to invoke `services.workers.main.run_all_workers()`.
- **`backend/workers/reservation_expiry.py`**:
  - Fixed invalid `SELECT DISTINCT ... FOR UPDATE` syntax by selecting distinct IDs in Python while holding `FOR UPDATE SKIP LOCKED` on reservation rows.
- **`bootstrap.sh`**:
  - Upgraded `cmd_status` to query worker heartbeats from `platform.worker_heartbeats`, report outbox lag breakdown across `core`, `identity`, and `market`, and count entries in `cp.dlq`.
- **`requirements.txt`**:
  - Added `redis>=5.0.0` for stream operations and consumer groups.

---

## 3. Platform Migrations Applied

The following idempotent migrations were created and applied via `ops/migrate.py`:

1. **`015_worker_dispatcher_outbox_grants.sql`**:
   - Granted multi-schema `SELECT, UPDATE, DELETE` outbox access on `identity.outbox`, `core.outbox`, and `market.outbox` to `svc_worker_core`.
   - Ensured table grants for `platform.worker_heartbeats` and `platform.event_consumers` for worker roles.

2. **`016_worker_rls_policies.sql`**:
   - Attached worker RLS policies for `identity.outbox`, `market.outbox`, `market.store_directory`, `market.listing_search`, and `market.ratable_orders` to allow `svc_worker_core, svc_worker_market, svc_monolith, cp_system` unrestricted operational access.

3. **`017_worker_enforce_tenant_exemption.sql`**:
   - Updated `sec.enforce_tenant()` trigger function to exempt background worker roles (`svc_worker_core`, `svc_worker_market`, `svc_monolith`) alongside `cp_system` and `cp_migrator`, allowing market read model indexing across tenant boundaries.

---

## 4. Verification Suite Results

### 4.1 Standalone 10-Assertion Test Suite
Executed via isolated runner `scratch/test_workers_service.py`:
- ✅ **Assertion 1: Worker Heartbeats** (`platform.worker_heartbeats`) — Records and updates worker heartbeats with timestamps and statuses.
- ✅ **Assertion 2: Multi-Schema Outbox Emission** (`cartpilot_common.outbox.emit`) — Successfully emits across both `core.outbox` and `identity.outbox` schemas.
- ✅ **Assertion 3: Outbox Dispatcher** (`dispatcher.py`) — Polls outbox batches with `FOR UPDATE SKIP LOCKED`, dispatches to Redis stream `cp.events`, and marks entries processed.
- ✅ **Assertion 4: StreamConsumer Execution** (`consumer.py`) — Reads stream entries, handles consumer group initialization, and dispatches messages to typed handlers.
- ✅ **Assertion 5: Consumer Idempotency** (`platform.event_consumers`) — Detects duplicate event deliveries and skips re-execution.
- ✅ **Assertion 6: Dead Letter Queue (DLQ) Routing** — After 5 consecutive failures, routes poison pills to `cp.dlq` with error message metadata.
- ✅ **Assertion 7: Market Indexer Read Models** (`market_indexer.py`) — Ingests `store.updated`, `listing.snapshot`, and `order.completed` events, updating `market.store_directory`, `market.listing_search`, and `market.ratable_orders`.
- ✅ **Assertion 8: Reservation Expiry Worker** (`process_expired_reservations`) — Safely expires outdated reservations using `FOR UPDATE SKIP LOCKED`.
- ✅ **Assertion 9: Scheduled Reconciliation** (`core_worker.py`) — Executes automated inventory audit cycles across store inventories.
- ✅ **Assertion 10: Notifier Worker Evaluation** (`notifier.py`) — Processes `order.placed` and `issue.created` stream events and formats actionable notifications.

**Results: 10 PASSED, 0 FAILED (100% Pass Rate).**

### 4.2 Standard System Verifications
- `python3 -m compileall backend/ services/ packages/ -q`: **PASSED** (0 errors).
- `npm --prefix cartpilot-merchant run check` (`tsc --noEmit`): **PASSED** (0 errors).
- `./bootstrap.sh doctor`: **PASSED** (All environment checks pass).
- `./bootstrap.sh status`: **PASSED** (Worker heartbeats, outbox lag by schema, and DLQ size displayed).
- `gateway/check_routes.py`: **PASSED** (All 33 FastAPI routes accounted for).

---

## 5. Rollback Plan

If any issue arises with the Workers service:
1. **Monolith Worker Fallback:** Revert `backend/workers/run.py` to run legacy loop logic, or run `./bootstrap.sh up --monolith`.
2. **Individual Worker Execution:** Each worker (`worker_dispatcher.py`, `worker_market.py`, `worker_notifier.py`, `worker_core.py`) can be run individually as standalone processes to isolate any component issues.
3. **Outbox Persistence:** The outbox tables (`*.outbox`) persist all unpublished events in Postgres safely even if the Redis stream or consumer is temporarily paused.
