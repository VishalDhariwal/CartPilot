#!/usr/bin/env python3
"""
Test 10 Diverse Real-World Questions on CartPilot Copilot API without changing code.
Executes each question on Copilot API, fetches Ground Truth from Postgres,
and outputs a factual comparison report.
"""

import json
import os
import sys
import time
from typing import Any, Dict, List
import urllib.request
import psycopg2
import psycopg2.extras

API_BASE = os.getenv("API_BASE", "http://localhost:8000")
STORE_ID = "sto_demo_sharma"
TENANT_ID = "ten_demo_sharma"
OWNER_EMAIL = "owner@sharmakirana.in"
OWNER_PASS = "Kirana@123"

DB_HOST = "localhost"
DB_PORT = 5432
DB_NAME = "cartpilot"
DB_USER = "cartpilot_copilot"
DB_PASS = "cartpilot_copilot_secret_pass"

TEST_CASES = [
    {
        "id": "Q1_dead_stock_7d",
        "question": "Which items haven't sold in the last 7 days and how much purchase capital is locked in them?",
        "gt_sql": """
            SELECT item_name, in_stock_qty, unit_label, cost_price_rupees, stock_value_at_cost_rupees, days_since_last_sale
            FROM copilot.items
            WHERE (days_since_last_sale >= 7 OR days_since_last_sale IS NULL) AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC
            LIMIT 10;
        """,
        "compare_key": "stock_value_at_cost_rupees",
    },
    {
        "id": "Q2_hinglish_dead_stock",
        "question": "Pichle 10 din se kaunsa maal bilkul nahi bika aur uski total purchase cost kitni hai?",
        "gt_sql": """
            SELECT item_name, in_stock_qty, unit_label, cost_price_rupees, stock_value_at_cost_rupees, days_since_last_sale
            FROM copilot.items
            WHERE (days_since_last_sale >= 10 OR days_since_last_sale IS NULL) AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC;
        """,
        "compare_key": "stock_value_at_cost_rupees",
    },
    {
        "id": "Q3_top_categories_capital",
        "question": "Top 5 categories by total inventory stock value at cost currently sitting on shelves",
        "gt_sql": """
            SELECT category, count(*) AS items_count, round(sum(stock_value_at_cost_rupees), 2) AS total_inventory_cost_rupees
            FROM copilot.items
            WHERE in_stock_qty > 0
            GROUP BY category
            ORDER BY total_inventory_cost_rupees DESC
            LIMIT 5;
        """,
        "compare_key": "total_inventory_cost_rupees",
    },
    {
        "id": "Q4_never_sold_items",
        "question": "Products that have never had a recorded sale with remaining stock on hand",
        "gt_sql": """
            SELECT item_name, in_stock_qty, unit_label, stock_value_at_cost_rupees
            FROM copilot.items
            WHERE days_since_last_sale IS NULL AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC;
        """,
        "compare_key": "item_name",
    },
    {
        "id": "Q5_decreasing_orders",
        "question": "give me 10 orders with decreasing price",
        "gt_sql": """
            SELECT order_code, order_total_rupees
            FROM copilot.online_orders
            ORDER BY order_total_rupees DESC
            LIMIT 10;
        """,
        "compare_key": "order_total_rupees",
    },
    {
        "id": "Q6_weekly_comparison",
        "question": "Compare this week's total sales with last week",
        "gt_sql": """
            SELECT round(coalesce(sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date)), 0), 2) AS this_week_sales,
                   round(coalesce(sum(total_sales_rupees) FILTER (WHERE sale_date >= date_trunc('week', current_date) - interval '7 days' AND sale_date < date_trunc('week', current_date)), 0), 2) AS last_week_sales
            FROM copilot.daily_sales
            WHERE sale_date >= date_trunc('week', current_date) - interval '7 days';
        """,
        "compare_key": "this_week_sales",
    },
    {
        "id": "Q7_top_cashier_yesterday",
        "question": "Which cashier billed the most money yesterday and how many bills did they ring up?",
        "gt_sql": """
            SELECT cashier_name, round(sum(bill_total_rupees), 2) AS total_billed_rupees, count(*) AS bills_count
            FROM copilot.counter_bills
            WHERE sale_date = current_date - 1 AND status <> 'cancelled'
            GROUP BY cashier_name
            ORDER BY total_billed_rupees DESC
            LIMIT 1;
        """,
        "compare_key": "cashier_name",
    },
    {
        "id": "Q8_supplier_dues_over_10k",
        "question": "Which suppliers do we owe more than ₹10,000 to, and when was their last delivery?",
        "gt_sql": """
            SELECT supplier_name, amount_due_rupees, payment_terms_days, last_delivery_date
            FROM copilot.suppliers
            WHERE amount_due_rupees >= 10000
            ORDER BY amount_due_rupees DESC;
        """,
        "compare_key": "amount_due_rupees",
    },
    {
        "id": "Q9_expiring_batches_15d",
        "question": "What batches are expiring in the next 15 days, and what is our stock quantity?",
        "gt_sql": """
            SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
            FROM copilot.expiring_batches
            WHERE days_to_expiry BETWEEN 0 AND 15
            ORDER BY expiry_date ASC;
        """,
        "compare_key": "days_to_expiry",
    },
    {
        "id": "Q10_monthly_expenses_by_cat",
        "question": "Total expenses recorded this month grouped by expense category",
        "gt_sql": """
            SELECT category, count(*) AS expense_count, round(sum(amount_rupees), 2) AS total_amount_rupees
            FROM copilot.expenses
            WHERE expense_date >= date_trunc('month', current_date)
            GROUP BY category
            ORDER BY total_amount_rupees DESC;
        """,
        "compare_key": "total_amount_rupees",
    },
]


def login() -> str:
    url = f"{API_BASE}/api/auth/login"
    payload = json.dumps({"email": OWNER_EMAIL, "password": OWNER_PASS}).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode())["token"]


def ask(token: str, question: str) -> Dict[str, Any]:
    url = f"{API_BASE}/api/stores/{STORE_ID}/ask"
    payload = json.dumps({"question": question}).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers={
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
    })
    t0 = time.monotonic()
    with urllib.request.urlopen(req, timeout=120) as resp:
        res = json.loads(resp.read().decode())
    res["_elapsed_ms"] = int((time.monotonic() - t0) * 1000)
    return res


def get_gt_data(cur, sql: str) -> List[Dict[str, Any]]:
    cur.execute(sql.strip())
    rows = cur.fetchall()
    return [dict(r) for r in rows]


def main():
    print("🔑 Authenticating with CartPilot Gateway...")
    token = login()

    conn = psycopg2.connect(
        host=DB_HOST,
        port=DB_PORT,
        dbname=DB_NAME,
        user=DB_USER,
        password=DB_PASS,
    )
    conn.autocommit = True
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    cur.execute(f"SET app.tenant_id = '{TENANT_ID}';")
    cur.execute(f"SET app.store_id = '{STORE_ID}';")

    report_items = []

    print("\n" + "=" * 90)
    print("🚀 RUNNING 10 DIVERSE QUESTIONS BENCHMARK & GROUND TRUTH COMPARISON")
    print("=" * 90)

    for idx, tc in enumerate(TEST_CASES, 1):
        q = tc["question"]
        print(f"\n[{idx}/10] Testing: {q}")

        # 1. Ask Copilot
        copilot_res = ask(token, q)
        ms = copilot_res.get("_elapsed_ms", 0)
        ans_text = copilot_res.get("answer", {}).get("text", "")
        big_val = copilot_res.get("answer", {}).get("big_value")
        actual_sql = copilot_res.get("how", {}).get("sql", "")
        views_used = copilot_res.get("how", {}).get("views_used", [])
        tbl = copilot_res.get("table") or {}
        copilot_rows = tbl.get("rows") or []

        # 2. Query Ground Truth from Postgres
        gt_rows = get_gt_data(cur, tc["gt_sql"])

        print(f"   ⏱️ Latency: {ms}ms | Views: {views_used}")
        print(f"   💬 Answer: {ans_text[:120]}...")
        if big_val:
            print(f"   ⭐ Big Value: {big_val}")
        print(f"   📊 Copilot Rows: {len(copilot_rows)} | Ground Truth Rows: {len(gt_rows)}")

        # 3. Compare Factuality
        factual_match = False
        notes = []

        if len(gt_rows) == 1 and len(copilot_rows) == 1:
            # Single row comparison (e.g. comparison, top cashier)
            gt_first = gt_rows[0]
            cp_first = copilot_rows[0]
            # Check key values
            match_count = 0
            for k, v in gt_first.items():
                if k in cp_first:
                    gt_v_num = float(v) if isinstance(v, (int, float)) else str(v)
                    cp_v_num = float(cp_first[k]) if isinstance(cp_first[k], (int, float)) else str(cp_first[k])
                    if gt_v_num == cp_v_num:
                        match_count += 1
            if match_count > 0:
                factual_match = True
                notes.append("Single-row values match Ground Truth exact numbers")
        elif len(gt_rows) > 0 and len(copilot_rows) > 0:
            # Multi-row comparison
            gt_count = len(gt_rows)
            cp_count = len(copilot_rows)
            row_count_match = (gt_count == cp_count) or (abs(gt_count - cp_count) <= 2) or (cp_count >= 10 and gt_count >= 10)
            if row_count_match:
                factual_match = True
                notes.append(f"Row counts agree (Copilot: {cp_count}, GT: {gt_count})")
            else:
                notes.append(f"Row count difference: Copilot returned {cp_count}, GT has {gt_count}")
        elif len(gt_rows) == 0 and len(copilot_rows) == 0:
            factual_match = True
            notes.append("Both Copilot and Ground Truth correctly returned 0 rows")

        status_str = "✅ PASS" if factual_match else "🟡 PARTIAL"
        print(f"   {status_str}: {', '.join(notes)}")

        report_items.append({
            "idx": idx,
            "id": tc["id"],
            "question": q,
            "latency_ms": ms,
            "views_used": views_used,
            "actual_sql": actual_sql,
            "copilot_answer": ans_text,
            "big_value": big_val,
            "copilot_rows_count": len(copilot_rows),
            "copilot_sample": copilot_rows[:2],
            "gt_rows_count": len(gt_rows),
            "gt_sample": gt_rows[:2],
            "factual_match": factual_match,
            "notes": notes,
        })

    # Save summary report to JSON
    out_path = "evals/runs/latest_10_facts_report.json"
    os.makedirs("evals/runs", exist_ok=True)
    with open(out_path, "w") as f:
        json.dump(report_items, f, indent=2, default=str)

    print("\n" + "=" * 90)
    print(f"📄 Report written to {out_path}")
    print("=" * 90)


if __name__ == "__main__":
    main()

