#!/usr/bin/env python3
"""
ops/scripts/setup_roles.py

Sets passwords for the platform database roles:
  - cp_migrator
  - cartpilot_app
  - cp_customer
  - cp_public
  - cp_system

Seeds context signing key v1 in sec.context_keys using CONTEXT_HMAC_KEY.
"""

import os
import secrets
import sys
from pathlib import Path
import psycopg2
from dotenv import load_dotenv

# Ensure .env is loaded
load_dotenv()

DEFAULT_PASSWORDS = {
    "cp_migrator": "cp_migrator_secret_pass",
    "cartpilot_app": "cartpilot_app_secret_pass",
    "cp_customer": "cp_customer_secret_pass",
    "cp_public": "cp_public_secret_pass",
    "cp_system": "cp_system_secret_pass",
    "cartpilot_copilot": "cartpilot_copilot_secret_pass",
    "svc_identity": "svc_identity_secret_pass",
    "svc_core": "svc_core_secret_pass",
    "svc_market": "svc_market_secret_pass",
    "svc_copilot": "svc_copilot_secret_pass",
    "svc_worker_core": "svc_worker_core_secret_pass",
    "svc_worker_market": "svc_worker_market_secret_pass",
    "svc_monolith": "svc_monolith_secret_pass",
}

DEFAULT_HMAC_KEY = "c47p1l0t_s3cur3_hm4c_k3y_s1gn1ng_t0k3n_2026_01"


def get_admin_url() -> str:
    return os.getenv("DATABASE_ADMIN_URL") or os.getenv(
        "DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/cartpilot"
    )


def setup_roles_and_keys() -> None:
    admin_url = get_admin_url()
    print(f"🔒 [SETUP_ROLES] Connecting as admin: {admin_url.split('@')[-1] if '@' in admin_url else admin_url}")

    conn = psycopg2.connect(admin_url)
    try:
        with conn:
            with conn.cursor() as cur:
                # 1. Configure role passwords & attributes
                for role, default_pw in DEFAULT_PASSWORDS.items():
                    env_var = f"{role.upper()}_DB_PASSWORD"
                    if role == "cartpilot_app":
                        env_var = "CP_APP_DB_PASSWORD"
                    pw = os.getenv(env_var, default_pw)

                    # Ensure role exists and update password
                    bypass_attr = "BYPASSRLS" if role == "cp_migrator" else "NOBYPASSRLS"
                    cur.execute(
                        f"""
                        DO $$
                        BEGIN
                            IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '{role}') THEN
                                CREATE ROLE {role} WITH LOGIN NOSUPERUSER {bypass_attr} PASSWORD %s;
                            ELSE
                                ALTER ROLE {role} WITH LOGIN NOSUPERUSER {bypass_attr} PASSWORD %s;
                            END IF;
                        END
                        $$;
                        """,
                        (pw, pw),
                    )
                    print(f"  🔑 Configured password and {bypass_attr} for role '{role}'")

                # Set timeout & safety parameters for roles
                cur.execute("ALTER ROLE cartpilot_app SET idle_in_transaction_session_timeout = '30s';")
                cur.execute("ALTER ROLE cp_customer SET idle_in_transaction_session_timeout = '15s';")
                cur.execute("ALTER ROLE cp_public SET statement_timeout = '5s';")
                cur.execute("ALTER ROLE cp_public SET default_transaction_read_only = on;")

                # 2. Seed context signing key v1 in sec.context_keys
                hmac_key_str = os.getenv("CONTEXT_HMAC_KEY", DEFAULT_HMAC_KEY)
                hmac_key_bytes = hmac_key_str.encode("utf-8")

                cur.execute(
                    """
                    INSERT INTO sec.context_keys (version, key, created_at, retired_at)
                    VALUES (1, %s, now(), NULL)
                    ON CONFLICT (version) DO UPDATE
                    SET key = EXCLUDED.key, retired_at = NULL;
                    """,
                    (hmac_key_bytes,),
                )
                print("  🛡️  Seeded context key v1 into sec.context_keys")

        print("✨ [SETUP_ROLES] All roles and context keys configured successfully.")
    finally:
        conn.close()


if __name__ == "__main__":
    setup_roles_and_keys()
