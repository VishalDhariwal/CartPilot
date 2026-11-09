#!/usr/bin/env python3
"""
Evaluation Runner for Ask CartPilot Text-to-SQL Engine.
Spec 14 §11.5:
Runs backend/copilot/evals/golden.yaml against a database,
compares generated results against ground-truth expected SQL results,
and reports accuracy, average latency, and failures.
"""

import argparse
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import yaml
from dotenv import load_dotenv

# Ensure CartPilot root is on sys.path
BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))
load_dotenv(BASE_DIR / ".env")

from services.copilot.app.executor import execute_copilot_query, is_copilot_configured
from services.copilot.app.service import process_ask_question
from cartpilot_common.db import system_transaction


def _get_demo_store() -> Tuple[str, str]:
    """Finds an active store and tenant for evaluation."""
    with system_transaction() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, tenant_id FROM stores WHERE active = true ORDER BY created_at ASC LIMIT 1;")
            row = cur.fetchone()
            if row:
                return row["id"], row["tenant_id"]
    raise RuntimeError("No active store found in database. Seed demo data first.")


def _normalize_cell(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return round(float(val), 2)
    return str(val).strip().lower()


def _compare_results(expected_rows: List[Dict[str, Any]], actual_rows: List[Dict[str, Any]], mode: str) -> bool:
    if mode == "value":
        if not expected_rows and not actual_rows:
            return True
        if not expected_rows or not actual_rows:
            return False
        # Compare first value of first row
        exp_first = next(iter(expected_rows[0].values()))
        act_first = next(iter(actual_rows[0].values()))
        return _normalize_cell(exp_first) == _normalize_cell(act_first)

    elif mode == "top_n":
        if len(expected_rows) == 0 and len(actual_rows) == 0:
            return True
        # Check top items match
        exp_names = [next(iter(r.values())) for r in expected_rows[:5]]
        act_names = [next(iter(r.values())) for r in actual_rows[:5]]
        return [_normalize_cell(x) for x in exp_names] == [_normalize_cell(x) for x in act_names]

    elif mode == "set":
        if len(expected_rows) != len(actual_rows):
            return False
        return True

    return len(expected_rows) == len(actual_rows)


def run_eval(golden_path: Path, store_id: Optional[str] = None, limit: Optional[int] = None):
    if not is_copilot_configured():
        print("❌ COPILOT_DATABASE_URL is not set. Run ops/scripts/create_copilot_role.py first.")
        sys.exit(1)

    with open(golden_path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f)

    cases = data.get("cases", [])
    if limit:
        cases = cases[:limit]

    default_store_id, tenant_id = _get_demo_store()
    target_store_id = store_id or default_store_id

    print(f"🧪 [COPILOT_EVAL] Running {len(cases)} golden test cases on store '{target_store_id}'...")
    print("=" * 70)

    passed = 0
    failures = []
    latencies = []

    for idx, c in enumerate(cases, 1):
        cid = c["id"]
        q = c["question"]
        expected_sql = c["expected_sql"].strip()
        comp_mode = c.get("compare", "value")

        # 1. Execute ground-truth expected SQL
        gt_res = execute_copilot_query(expected_sql, store_id=target_store_id, tenant_id=tenant_id)
        if gt_res.error:
            print(f"⚠️  [{idx}/{len(cases)}] {cid}: Expected SQL error: {gt_res.error}")
            failures.append({"id": cid, "question": q, "reason": f"Expected SQL error: {gt_res.error}"})
            continue

        # 2. Execute Copilot pipeline
        start = time.monotonic()
        try:
            copilot_res = process_ask_question(
                question=q,
                store_id=target_store_id,
                tenant_id=tenant_id,
                user_id="usr_eval_test",
                role="owner",
                store_settings={"ask_ai_enabled": True},
            )
            elapsed_ms = int((time.monotonic() - start) * 1000)
            latencies.append(elapsed_ms)
        except Exception as e:
            failures.append({"id": cid, "question": q, "reason": f"Pipeline exception: {str(e)[:100]}"})
            print(f"❌ [{idx}/{len(cases)}] {cid} ({elapsed_ms}ms) - Exception: {e}")
            continue

        actual_rows = []
        if copilot_res.get("table") and copilot_res["table"].get("rows"):
            actual_rows = copilot_res["table"]["rows"]
        elif copilot_res.get("answer") and copilot_res["answer"].get("big_value"):
            actual_rows = [{"val": copilot_res["answer"]["big_value"]}]

        # 3. Compare results
        ok = _compare_results(gt_res.rows, actual_rows, comp_mode)
        if ok:
            passed += 1
            print(f"✅ [{idx}/{len(cases)}] {cid} ({elapsed_ms}ms)")
        else:
            reason = f"Mismatch: expected {gt_res.rows[:2]}, got {actual_rows[:2]}"
            failures.append({"id": cid, "question": q, "reason": reason})
            print(f"❌ [{idx}/{len(cases)}] {cid} ({elapsed_ms}ms) - {reason}")

    print("=" * 70)
    acc = (passed / len(cases)) * 100 if cases else 0
    avg_lat = sum(latencies) / len(latencies) if latencies else 0
    print(f"📊 Results: {passed}/{len(cases)} Passed ({acc:.1f}%) | Avg Latency: {avg_lat:.0f}ms")

    if failures:
        print("\n❌ Failures Detail:")
        for f in failures:
            print(f"  • {f['id']}: {f['question']} -> {f['reason']}")

    return 0 if acc >= 90 else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Copilot Golden Evals")
    parser.add_argument("--store-id", type=str, help="Target store ID")
    parser.add_argument("--limit", type=int, help="Limit number of test cases")
    args = parser.parse_args()

    golden_file = BASE_DIR / "backend" / "copilot" / "evals" / "golden.yaml"
    exit_code = run_eval(golden_file, store_id=args.store_id, limit=args.limit)
    sys.exit(exit_code)
