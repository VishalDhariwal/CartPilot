"""
Test Buyer OTP Verification Bypass.
Verifies that:
1. Requesting an OTP immediately issues a valid customer JWT token and profile when bypass is active.
2. Verifying with any code (or dev code) succeeds without requiring an SMS OTP.
3. The customer token can authenticate against /api/auth/me.
"""

import pytest
import requests
import random

GATEWAY_URL = "http://localhost:8000"


def test_buyer_otp_request_bypass():
    test_phone = f"+9198{random.randint(10000000, 99999999)}"
    resp = requests.post(
        f"{GATEWAY_URL}/api/auth/otp/request",
        json={"phone": test_phone},
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 200, f"Expected 200, got {resp.status_code}: {resp.text}"
    data = resp.json()
    assert "token" in data, "Response should contain token when bypass is enabled"
    assert data["token"] is not None
    assert "customer" in data
    assert data["customer"]["phone"] == test_phone

    # Verify token allows accessing customer /api/auth/me
    token = data["token"]
    me_resp = requests.get(
        f"{GATEWAY_URL}/api/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert me_resp.status_code == 200, f"Expected 200, got {me_resp.status_code}: {me_resp.text}"
    me_data = me_resp.json()
    assert me_data.get("kind") == "customer"
    assert me_data.get("customer", {}).get("phone") == test_phone


def test_buyer_otp_verify_arbitrary_code():
    test_phone = f"+9197{random.randint(10000000, 99999999)}"
    # Directly call verify with any 6-digit code without prior request
    resp = requests.post(
        f"{GATEWAY_URL}/api/auth/otp/verify",
        json={"phone": test_phone, "code": "888888"},
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 200, f"Expected 200, got {resp.status_code}: {resp.text}"
    data = resp.json()
    assert "token" in data
    assert data["customer"]["phone"] == test_phone

    # Verify token
    token = data["token"]
    me_resp = requests.get(
        f"{GATEWAY_URL}/api/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json().get("customer", {}).get("phone") == test_phone
