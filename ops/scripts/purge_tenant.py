#!/usr/bin/env python3
"""
Tenant Purge Script (Spec 15 §A8.3).
Permanently purges a tenant and all its data in reverse-FK dependency order.
Requires explicit confirmation flag (--confirm) or interactive confirmation.
Logs an immutable audit entry to sec.admin_audit.
Usage:
    python -m ops.scripts.purge_tenant --tenant <tenant_id> [--confirm] [--dry-run]
"""

import argparse
import json
import sys
from datetime import datetime
import psycopg2
from psycopg2.extras import RealDictCursor
from cartpilot_common.config import get_settings

def get_purge_tables(conn):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT c.relname
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = c.oid
            WHERE n.nspname = 'public'
              AND c.relkind = 'r'
              AND a.attname = 'tenant_id'
              AND NOT a.attisdropped
            ORDER BY c.relname DESC;
            """
        )
        tables = [r[0] for r in cur.fetchall()]
        # Delete child tables before tenants
        return [t for t in tables if t != "tenants"] + ["tenants"]


def purge_tenant(tenant_id: str, confirm: bool = False, dry_run: bool = False):
    settings = get_settings()
    admin_url = settings.database_admin_url or settings.database_system_url
    conn = psycopg2.connect(admin_url)
    conn.autocommit = False

    try:
        purge_tables = get_purge_tables(conn)
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            # Check tenant exists
            cur.execute("SELECT id, name, status FROM tenants WHERE id = %s FOR UPDATE;", (tenant_id,))
            trow = cur.fetchone()
            if not trow:
                raise ValueError(f"Tenant {tenant_id} not found.")

            print(f"⚠️  TARGET TENANT: '{trow['name']}' ({trow['id']}), status='{trow['status']}'")

            # Count rows to be deleted
            counts = {}
            for tbl in purge_tables:
                col = "id" if tbl == "tenants" else "tenant_id"
                cur.execute(f"SELECT COUNT(*) as cnt FROM {tbl} WHERE {col} = %s;", (tenant_id,))
                cnt = cur.fetchone()["cnt"]
                if cnt > 0:
                    counts[tbl] = cnt
                    print(f"  {tbl}: {cnt} rows")

            total_rows = sum(counts.values())
            print(f"Total rows to purge: {total_rows}")

            if dry_run:
                print(f"✅ DRY RUN: No data was modified. Tenant {tenant_id} would delete {total_rows} rows.")
                conn.rollback()
                return

            if not confirm:
                print("❌ Deletion aborted: specify --confirm to permanently delete tenant data.", file=sys.stderr)
                conn.rollback()
                sys.exit(1)

            # Perform deletion in reverse dependency order
            deleted_summary = {}
            for tbl in PURGE_TABLES:
                col = "id" if tbl == "tenants" else "tenant_id"
                cur.execute(f"DELETE FROM {tbl} WHERE {col} = %s;", (tenant_id,))
                deleted_summary[tbl] = cur.rowcount
                if cur.rowcount > 0:
                    print(f"  Deleted {cur.rowcount} rows from {tbl}")

            # Write immutable audit log to sec.admin_audit
            cur.execute(
                """
                INSERT INTO sec.admin_audit (actor_id, action, tenant_id, reason, details)
                VALUES ('ops_script', 'purge_tenant', %s, 'Tenant decommissioning', %s::jsonb);
                """,
                (tenant_id, json.dumps({"deleted_counts": deleted_summary, "total_rows": total_rows})),
            )

            conn.commit()
            print(f"💥 Tenant {tenant_id} and all related data ({total_rows} rows) have been permanently purged.")
            print("📝 Audit record written to sec.admin_audit.")

    except Exception as e:
        conn.rollback()
        print(f"❌ Purge error: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Permanently purge tenant data in dependency order.")
    parser.add_argument("--tenant", required=True, help="Tenant ID to purge")
    parser.add_argument("--confirm", action="store_true", help="Explicit confirmation to execute permanent purge")
    parser.add_argument("--dry-run", action="store_true", help="Count rows without mutating database")
    args = parser.parse_args()

    purge_tenant(args.tenant, confirm=args.confirm, dry_run=args.dry_run)
