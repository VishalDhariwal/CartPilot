# Track 0 Plan: Shared Package (`packages/cartpilot_common`)

**Date:** 2026-10-25  
**Author:** Implementing Agent  
**Spec Reference:** [16_SERVICES_ARCHITECTURE_PLAN.md §6 & §11 Track 0](file:///Users/vishaldhariwal/Code/Projects/CartPilot/docs/specs/16_SERVICES_ARCHITECTURE_PLAN.md)

---

## 1. Objective

Create `packages/cartpilot_common` containing shared infrastructure, data contracts, and pure functions. Switch the monolith's imports to `cartpilot_common` so there is a single source of truth with zero behavioral change.

Per Spec 16 §6:
* `cartpilot_common` holds **only infrastructure and pure functions**.
* **No domain models, no SQL against service tables.**
* Versioned (`__version__ = "0.1.0"`).

---

## 2. Package Structure

```
packages/
  cartpilot_common/
    pyproject.toml
    README.md
    cartpilot_common/
      __init__.py       # __version__ = "0.1.0"
      errors.py         # PlatformError hierarchy, standard JSON error responses
      pricing.py        # Single source for money/tax/discount/rounding formulas (Spec 16 §0.4)
      ids.py            # Prefixed ULID/UUIDv7 ID generator
      outbox.py         # emit() supporting per-schema outbox tables & event_version
      units.py          # format_qty, kg/g & L/ml conversions matching frontend pricing.ts
      context.py        # RequestCtx dataclass, thread-local contextvars, DB context reader
      db.py             # Role-based DB pools, sign_context(), transaction(ctx)
      logging.py        # Structured JSON logger (ts, level, service, request_id, ms, no PII)
      tracing.py        # OpenTelemetry instrumentation with no-op fallback
      events/           # Versioned event JSON schemas
        store.updated.json
        store.status_changed.json
        listing.snapshot.json
        listing.removed.json
        order.placed.json
        order.status_changed.json
        order.completed.json
        order_issue.created.json
        approval.requested.json
        approval.decided.json
```

---

## 3. Migration & Monolith Compatibility

1. **Move / Copy Modules:**
   * `errors.py`, `pricing.py`, `ids.py`, `outbox.py` copied from `backend/core/*` into `packages/cartpilot_common/cartpilot_common/`.
   * `backend/core/errors.py`, `backend/core/pricing.py`, `backend/core/ids.py`, `backend/core/outbox.py`, `backend/core/tenancy_ctx.py` will re-export from `cartpilot_common` to preserve backward compatibility for any existing code.
2. **Install in Virtual Environment:**
   * Run `pip install -e packages/cartpilot_common` in `./venv`.
3. **Switch Monolith Imports:**
   * Update key entry points ([`backend/main.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/main.py), [`backend/core/auth.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/auth.py), [`backend/core/db.py`](file:///Users/vishaldhariwal/Code/Projects/CartPilot/backend/core/db.py)) to consume `cartpilot_common`.

---

## 4. Risks & Mitigations

* **Risk:** Inadvertently altering pricing or rounding logic.  
  *Mitigation:* Verbatim copy of `pricing.py` preserving every integer division formula.
* **Risk:** Circular imports between monolith and package.  
  *Mitigation:* `cartpilot_common` has zero imports from `backend/`.
* **Risk:** Missing package dependency when running monolith.  
  *Mitigation:* Re-exports in `backend/core/` + `pyproject.toml` + local editable install.

---

## 5. Rollback Plan

If any regression occurs:
1. Revert re-exports in `backend/core/` to point back to original in-tree implementations.
2. Monolith remains 100% self-contained.
