# Track 0 Report: Shared Package (`packages/cartpilot_common`)

**Date:** 2026-10-25  
**Author:** Implementing Agent  
**Spec Reference:** [16_SERVICES_ARCHITECTURE_PLAN.md §6 & §11 Track 0](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md)  
**Status:** Completed & Verified  

---

## 1. What Moved & Created

Created `packages/cartpilot_common` version `0.1.0` as an installable Python package adhering to all Spec 16 §6 rules (infrastructure & pure functions only; no domain models, no SQL against service tables).

| File | Purpose | Source / Notes |
|---|---|---|
| `packages/cartpilot_common/pyproject.toml` | Package build definition | Setuptools, requires Python >= 3.11 |
| `packages/cartpilot_common/cartpilot_common/__init__.py` | Package version | `__version__ = "0.1.0"` |
| `packages/cartpilot_common/cartpilot_common/errors.py` | Error hierarchy | `PlatformError`, `NotFoundError`, `UnauthorizedError`, `ForbiddenError`, `ConflictError`, `InsufficientStockError`, `platform_error_handler` |
| `packages/cartpilot_common/cartpilot_common/pricing.py` | Single source of pricing | Exact formulas preserved: `line_total`, `qty_from_amount`, `handling_loss_allowance`, `calculate_tax_breakdown`, `billing_coverage`, `round_to_rupee`, `allocate_discount` |
| `packages/cartpilot_common/cartpilot_common/ids.py` | Prefixed unique IDs | `new_id(prefix)` using UUIDv7 / UUIDv4 fallback |
| `packages/cartpilot_common/cartpilot_common/units.py` | Unit conversions & display | `format_qty`, `rupees`, `kg_to_g`, `g_to_kg`, `l_to_ml`, `ml_to_l` mirroring frontend `pricing.ts` |
| `packages/cartpilot_common/cartpilot_common/outbox.py` | Outbox event emission | `emit()` supporting per-schema outboxes (`core.outbox`, `identity.outbox`, `market.outbox`) and `event_version` |
| `packages/cartpilot_common/cartpilot_common/context.py` | Context variables & DB verification | `RequestCtx`, `get_current_tenant_id()`, `set_current_tenant_id()`, `read_db_context()`, `parse_signed_ctx_string()` |
| `packages/cartpilot_common/cartpilot_common/db.py` | Multi-pool database layer | `sign_context()`, `transaction()`, `customer_transaction()`, `system_transaction()`, `public_transaction()` |
| `packages/cartpilot_common/cartpilot_common/logging.py` | Structured JSON logging | `format_access_log()`, `JSONFormatter`, zero PII |
| `packages/cartpilot_common/cartpilot_common/tracing.py` | OpenTelemetry | OpenTelemetry instrumentation with graceful no-op when unset |
| `packages/cartpilot_common/cartpilot_common/events/*.json` | 11 Event contracts | Versioned JSON schemas for `listing.*`, `store.*`, `order.*`, `approval.*`, `rating.*` |

---

## 2. Monolith Integration

1. Installed `cartpilot_common` in editable mode (`pip install -e packages/cartpilot_common`) in virtual environment.
2. In-tree core modules updated to re-export directly from `cartpilot_common`:
   - [`backend/core/errors.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/errors.py)
   - [`backend/core/pricing.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/pricing.py)
   - [`backend/core/ids.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/ids.py)
   - [`backend/core/outbox.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/outbox.py)
   - [`backend/core/tenancy_ctx.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/tenancy_ctx.py)
3. [`backend/core/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/db.py) imports `sign_context` from `cartpilot_common.db`.
4. [`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py) uses `format_access_log` from `cartpilot_common.logging`.

---

## 3. Verification & Checks

* `python -m compileall backend/ -q`: **0 syntax/import errors**.
* `npm --prefix cartpilot-merchant run check`: **0 TypeScript errors** (`tsc --noEmit` passed).
* `python -m py_compile packages/cartpilot_common/cartpilot_common/*.py`: **0 errors**.
* `./bootstrap.sh doctor`: **Passed**.
* `run_security_guard_checks()`: **0 failures**.

---

## 4. What is Still Pointing at the Monolith

* All HTTP routes and API logic remain served by the monolith (`backend/`).
* No services have been extracted or decoupled yet; Track 0 prepares the pure foundation for Track 1 (**Identity**).

---

## 5. Rollback Steps

If any issues arise:
1. Restore original in-tree definitions in `backend/core/{errors,pricing,ids,outbox,tenancy_ctx}.py`.
2. Uninstall `cartpilot-common` via `pip uninstall cartpilot-common`.

---

## 6. Manual Verification for the Owner

You may run the following to verify Track 0:
```bash
./bootstrap.sh doctor
./venv/bin/python -c "import cartpilot_common; print('cartpilot_common v', cartpilot_common.__version__)"
npm --prefix cartpilot-merchant run check
```
