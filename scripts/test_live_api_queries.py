#!/usr/bin/env python3
"""
Test Live Copilot API with the new Agentic Schema-Tool + Retry Architecture.
"""

import json
import time
import urllib.request

API_BASE = "http://localhost:8000"
STORE_ID = "sto_demo_sharma"
OWNER_EMAIL = "owner@sharmakirana.in"
OWNER_PASS = "Kirana@123"


def login() -> str:
    url = f"{API_BASE}/api/auth/login"
    payload = json.dumps({"email": OWNER_EMAIL, "password": OWNER_PASS}).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode())["token"]


def ask(token: str, question: str) -> dict:
    url = f"{API_BASE}/api/stores/{STORE_ID}/ask"
    payload = json.dumps({"question": question}).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers={
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}"
    })
    t0 = time.monotonic()
    with urllib.request.urlopen(req, timeout=120) as resp:
        res = json.loads(resp.read().decode())
    res["_elapsed_ms"] = int((time.monotonic() - t0) * 1000)
    return res


def main():
    token = login()
    print("🔑 Authenticated successfully.")
    
    test_queries = [
        "Hello how are you?",
        "give me the latest order",
        "Dukan ka pichle 30 din ka total business summary: Total Sales, Gross Profit, Total Expenses aur Net Profit"
    ]
    
    for q in test_queries:
        print("\n" + "=" * 80)
        print(f"❓ QUESTION: {q}")
        print("=" * 80)
        res = ask(token, q)
        print(f"⏱️ Total Response Time: {res.get('_elapsed_ms')} ms")
        print(f"💬 Answer: {res.get('answer', {}).get('text')}")
        if res.get("answer", {}).get("big_value"):
            print(f"⭐ Big Value: {res.get('answer', {}).get('big_value')}")
        how = res.get("how", {})
        print(f"🛠️ Source: {how.get('source')} | Attempts: {how.get('attempts', 1)}")
        print(f"📊 Views Used: {how.get('views_used')}")
        if how.get("sql"):
            print(f"📝 Executed SQL:\n{how.get('sql').strip()}")
        tbl = res.get("table") or {}
        if tbl.get("rows"):
            print(f"📋 Table Rows Count: {len(tbl['rows'])}")
            print(f"   First row sample: {tbl['rows'][0]}")


if __name__ == "__main__":
    main()

