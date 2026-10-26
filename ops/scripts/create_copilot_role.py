#!/usr/bin/env python3
"""
Create or update the cartpilot_copilot read-only login role.
Spec 14 §2.1:
- LOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE, CONNECTION LIMIT 10
- Sets statement_timeout='4s', idle_in_transaction_session_timeout='10s', default_transaction_read_only=on
- Revokes public schema access, grants copilot schema USAGE & SELECT
"""

import os
import sys
import psycopg2
from dotenv import load_dotenv

load_dotenv()


def create_or_update_copilot_role():
    admin_url = os.getenv("DATABASE_ADMIN_URL") or os.getenv(
        "DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/cartpilot"
    )
    password = os.getenv("COPILOT_DB_PASSWORD", "cartpilot_copilot_secret_pass")

    print(f"🔒 [COPILOT_ROLE] Connecting to admin DB: {admin_url.split('@')[-1] if '@' in admin_url else admin_url}")
    conn = psycopg2.connect(admin_url)
    conn.autocommit = True

    try:
        with conn.cursor() as cur:
            # Check if role exists
            cur.execute("SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cartpilot_copilot';")
            role_exists = cur.fetchone() is not None

            if not role_exists:
                print("  👤 Creating role 'cartpilot_copilot'...")
                cur.execute(
                    """
                    CREATE ROLE cartpilot_copilot WITH 
                        LOGIN 
                        NOSUPERUSER 
                        NOBYPASSRLS 
                        NOCREATEDB 
                        NOCREATEROLE 
                        CONNECTION LIMIT 10 
                        PASSWORD %s;
                    """,
                    (password,),
                )
            else:
                print("  🔄 Updating existing role 'cartpilot_copilot'...")
                cur.execute(
                    """
                    ALTER ROLE cartpilot_copilot WITH 
                        LOGIN 
                        NOSUPERUSER 
                        NOBYPASSRLS 
                        NOCREATEDB 
                        NOCREATEROLE 
                        CONNECTION LIMIT 10 
                        PASSWORD %s;
                    """,
                    (password,),
                )

            # Enforce safety configuration on the role
            cur.execute("ALTER ROLE cartpilot_copilot SET statement_timeout = '4s';")
            cur.execute("ALTER ROLE cartpilot_copilot SET idle_in_transaction_session_timeout = '10s';")
            cur.execute("ALTER ROLE cartpilot_copilot SET default_transaction_read_only = on;")
            cur.execute("ALTER ROLE cartpilot_copilot SET lock_timeout = '1s';")
            cur.execute("ALTER ROLE cartpilot_copilot SET work_mem = '16MB';")
            cur.execute("ALTER ROLE cartpilot_copilot SET search_path = 'copilot';")

            # Revoke public schema access
            cur.execute("REVOKE ALL ON SCHEMA public FROM cartpilot_copilot;")
            cur.execute("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM cartpilot_copilot;")
            cur.execute("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM cartpilot_copilot;")
            cur.execute("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM cartpilot_copilot;")

            # Grant schema copilot access if copilot schema exists
            cur.execute("SELECT 1 FROM information_schema.schemata WHERE schema_name = 'copilot';")
            if cur.fetchone():
                cur.execute("GRANT USAGE ON SCHEMA copilot TO cartpilot_copilot;")
                # Views only. The chat log tables (copilot_conversations / copilot_messages) and any future
                # table in this schema must NOT be readable by the role that runs model-written SQL.
                cur.execute("REVOKE ALL ON ALL TABLES IN SCHEMA copilot FROM cartpilot_copilot;")
                cur.execute("ALTER DEFAULT PRIVILEGES IN SCHEMA copilot REVOKE ALL ON TABLES FROM cartpilot_copilot;")
                cur.execute(
                    "SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'copilot'::regnamespace AND c.relkind = 'v';"
                )
                for (view_name,) in cur.fetchall():
                    cur.execute(f'GRANT SELECT ON copilot."{view_name}" TO cartpilot_copilot;')
                print("  ✅ Granted USAGE on schema 'copilot' and SELECT on its views to 'cartpilot_copilot'.")
            else:
                print("  ℹ️ Schema 'copilot' does not exist yet (run migration 012_copilot.sql).")

        print("✨ [COPILOT_ROLE] Role 'cartpilot_copilot' successfully configured.")
    finally:
        conn.close()


if __name__ == "__main__":
    create_or_update_copilot_role()
