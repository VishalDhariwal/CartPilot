import json
import uuid
import urllib.request
import urllib.error

BASE = "http://localhost:8000"

def post_json(path, data, token=None):
    req = urllib.request.Request(
        f"{BASE}{path}",
        data=json.dumps(data).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            **({"Authorization": f"Bearer {token}"} if token else {})
        },
        method="POST"
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode("utf-8"))

def get_json(path, token=None):
    req = urllib.request.Request(
        f"{BASE}{path}",
        headers={
            **({"Authorization": f"Bearer {token}"} if token else {})
        },
        method="GET"
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode("utf-8"))

print("1. Request OTP for customer 9876543210...")
otp_res = post_json("/api/auth/otp/request", {"phone": "+919876543210"})
print("OTP sent:", otp_res)

print("2. Verify OTP for customer...")
verify_res = post_json("/api/auth/otp/verify", {"phone": "+919876543210", "code": "123456"})
cust_token = verify_res["token"]
print("Customer logged in! Token:", cust_token[:15], "...")

print("3. Check available stores...")
stores_res = get_json("/api/market/stores")
print(f"Found {stores_res['count']} stores:")
for s in stores_res["stores"]:
    print(f" - {s['name']} (slug: {s['slug']}, id: {s['id']})")

print("4. Find a product in target store...")
search_res = get_json("/api/market/search")
items = search_res.get("items", [])
product = items[0]
store_slug = product["best_store"]["slug"]
store_id = product["best_store"]["id"]
print(f" - Item: {product['product_name']} (id: {product['product_id']}, store: {store_slug})")

print("5. Placing order as customer...")
order_payload = {
    "store_slug": store_slug,
    "fulfillment": "pickup",
    "items": [{"product_id": product["product_id"], "qty": 1}],
    "idempotency_key": f"test_idemp_{uuid.uuid4().hex[:12]}"
}

order_res = post_json("/api/orders", order_payload, token=cust_token)
created_order = order_res["order"]
print(f"Order created! ID: {created_order['id']}, Status: {created_order['status']}")

print("6. Confirming payment (test-pay)...")
pay_res = post_json(f"/api/orders/{created_order['id']}/test-pay", {}, token=cust_token)
print(f"Payment confirmed! Status: {pay_res.get('status')}")

print("7. Verifying order reflection in store vendor portal...")
# Log in as store staff / owner:
import psycopg2
conn = psycopg2.connect("postgresql://postgres:postgres@localhost:5432/cartpilot")
with conn.cursor() as cur:
    cur.execute("SELECT u.email, m.store_id, s.name, m.role FROM identity.users u JOIN identity.memberships m ON m.user_id = u.id JOIN identity.stores s ON s.id = m.store_id WHERE s.id = %s LIMIT 1;", (store_id,))
    staff_row = cur.fetchone()
    print("Store staff member:", staff_row)

if staff_row:
    email, s_id, store_name, role = staff_row
    # Login staff
    login_staff = post_json("/api/auth/login", {"email": email, "password": "Kirana@123"})
    staff_token = login_staff["token"]
    print(f"Staff ({email}) logged in successfully!")

    store_orders = get_json(f"/api/stores/{s_id}/orders?tab=active", token=staff_token)
    active_ids = [o["id"] for o in store_orders.get("orders", [])]
    print(f"Active orders for store '{store_name}' ({len(active_ids)} total on portal board): {active_ids[:5]}")
    if created_order["id"] in active_ids:
        print(f"🎉 VERIFIED: Order {created_order['id']} is IMMEDIATELY REFLECTED in store '{store_name}' vendor portal!")
    else:
        print("FAIL: Order not found in active orders.")
