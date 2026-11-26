import os
import pytest
from fastapi.testclient import TestClient

from services.legacy.app.main import app
from cartpilot_common.errors import PlatformError
from cartpilot_common.money import rupees_to_paise, paise_to_rupees, format_inr
from cartpilot_common.ids import new_id
from cartpilot_common.audit import compute_movement_hash, GENESIS_HASH


@pytest.fixture
def client():
    return TestClient(app)


def test_money_helpers():
    assert rupees_to_paise(10) == 1000
    assert rupees_to_paise("49.99") == 4999
    assert rupees_to_paise(49.99) == 4999
    assert rupees_to_paise("1500.50") == 150050
    assert paise_to_rupees(150050) == 1500.50
    assert format_inr(150050) == "₹1,500.50"


def test_id_generator():
    assert new_id("sto").startswith("sto_")
    assert new_id("ten").startswith("ten_")
    assert new_id("mov_").startswith("mov_")


def test_audit_hash_deterministic():
    data = {"id": "mov_1", "qty_delta": 5, "type": "OPENING"}
    h1 = compute_movement_hash(GENESIS_HASH, data)
    h2 = compute_movement_hash(GENESIS_HASH, data)
    assert h1 == h2
    assert len(h1) == 64


def test_staff_auth_flow(client, test_db_url):
    unique_email = f"owner_{new_id('u')}@example.com"
    # Signup
    signup_res = client.post(
        "/api/auth/signup",
        json={
            "email": unique_email,
            "password": "StrongPassword123!",
            "name": "Platform Test Owner",
            "business_name": "Test Retail Ltd",
        },
    )
    assert signup_res.status_code == 200
    signup_data = signup_res.json()
    assert "token" in signup_data
    assert signup_data["tenant"]["status"] in ("active", "pending")

    # Login
    login_res = client.post(
        "/api/auth/login",
        json={"email": unique_email, "password": "StrongPassword123!"},
    )
    assert login_res.status_code == 200
    token = login_res.json()["token"]

    # /me
    me_res = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_res.status_code == 200
    me_data = me_res.json()
    assert me_data["kind"] == "staff"
    assert me_data["user"]["email"] == unique_email
    assert len(me_data["memberships"]) >= 1


def test_customer_otp_flow(client, test_db_url):
    unique_phone = f"+91{new_id('p')[:9]}"
    # Request OTP
    otp_res = client.post("/api/auth/otp/request", json={"phone": unique_phone})
    assert otp_res.status_code == 200

    # Verify OTP (dev mode)
    verify_res = client.post(
        "/api/auth/otp/verify",
        json={"phone": unique_phone, "code": "123456"},
    )
    assert verify_res.status_code == 200
    cust_token = verify_res.json()["token"]

    # Customer /me
    cust_me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {cust_token}"})
    assert cust_me.status_code == 200
    assert cust_me.json()["kind"] == "customer"
    assert cust_me.json()["customer"]["phone"] == unique_phone
