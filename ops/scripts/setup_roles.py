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
    "svc_storeops": "svc_storeops_secret_pass",
    "svc_orders": "svc_orders_secret_pass",
    "svc_pos": "svc_pos_secret_pass",
    "svc_catalog": "svc_catalog_secret_pass",
    "svc_inventory": "svc_inventory_secret_pass",
    "svc_procurement": "svc_procurement_secret_pass",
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
                cur.execute("ALTER ROLE svc_monolith SET search_path = orders, pos, storeops, procurement, catalog, inventory, core, identity, market, copilot, platform, sec, public;")
                cur.execute("ALTER ROLE svc_orders SET search_path = orders, catalog, inventory, identity, core, platform, sec, public;")
                cur.execute("ALTER ROLE svc_pos SET search_path = pos, catalog, inventory, core, identity, platform, sec, public;")
                cur.execute("ALTER ROLE svc_storeops SET search_path = storeops, catalog, inventory, pos, orders, procurement, identity, platform, sec, public;")
                cur.execute("ALTER ROLE svc_procurement SET search_path = procurement, catalog, inventory, core, identity, platform, sec, public;")
                cur.execute("ALTER ROLE svc_inventory SET search_path = inventory, core, catalog, sec, public;")
                cur.execute("ALTER ROLE svc_catalog SET search_path = catalog, core, sec, public;")

                # Cross-schema grants
                cur.execute(
                    """
                    DO $$
                    DECLARE
                        r TEXT;
                        s TEXT;
                        roles TEXT[] := ARRAY[
                            'svc_inventory', 'svc_catalog', 'svc_procurement', 'svc_orders',
                            'svc_pos', 'svc_storeops', 'svc_identity', 'svc_market',
                            'svc_copilot', 'svc_core', 'svc_monolith', 'svc_worker_core',
                            'svc_worker_market', 'cartpilot_app',
                            'cartpilot_copilot_owner', 'cp_system', 'cp_customer'
                        ];
                        schemas TEXT[] := ARRAY[
                            'catalog', 'inventory', 'pos', 'orders', 'procurement',
                            'storeops', 'core', 'identity', 'market', 'copilot',
                            'auth', 'sec', 'platform', 'public', 'public_api'
                        ];
                    BEGIN
                        FOREACH r IN ARRAY roles LOOP
                            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
                                FOREACH s IN ARRAY schemas LOOP
                                    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = s) THEN
                                        EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I;', s, r);
                                        EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO %I;', s, r);
                                        EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA %I TO %I;', s, r);
                                        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON TABLES TO %I;', s, r);
                                        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON SEQUENCES TO %I;', s, r);
                                    END IF;
                                END LOOP;

                                IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'auth') THEN
                                    EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO %I;', r);
                                    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA auth GRANT EXECUTE ON FUNCTIONS TO %I;', r);
                                END IF;
                                IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'sec') THEN
                                    EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sec TO %I;', r);
                                    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA sec GRANT EXECUTE ON FUNCTIONS TO %I;', r);
                                END IF;
                            END IF;
                        END LOOP;

                        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cartpilot_copilot') THEN
                            FOREACH s IN ARRAY ARRAY['orders', 'pos', 'identity', 'catalog', 'inventory', 'procurement', 'storeops'] LOOP
                                IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = s) THEN
                                    EXECUTE format('REVOKE SELECT ON ALL TABLES IN SCHEMA %I FROM cartpilot_copilot;', s);
                                END IF;
                            END LOOP;
                            IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'copilot' AND table_name = 'copilot_messages') THEN
                                REVOKE SELECT ON copilot.copilot_messages, copilot.copilot_conversations FROM cartpilot_copilot;
                            END IF;
                        END IF;
                    END;
                    $$;
                    """
                )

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
