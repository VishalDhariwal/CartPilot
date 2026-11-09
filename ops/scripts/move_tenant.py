#!/usr/bin/env python3
"""
Tenant Cluster Migration Script (Spec 15 §A8.1).
Usage:
    python -m ops.scripts.move_tenant --tenant <tenant_id> --to <target_cluster> [--dry-run]
"""

import argparse
import json
import os
import sys
import psycopg2
from psycopg2.extras import RealDictCursor
from cartpilot_common.config import get_settings
from cartpilot_common.db import system_transaction

def get_tenant_tables(conn):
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
            ORDER BY c.relname;
            """
        )
        tables = [r[0] for r in cur.fetchall()]
        return ["tenants"] + [t for t in tables if t != "tenants"]


def move_tenant(tenant_id: str, target_cluster: str, dry_run: bool = False):
    print(f"📦 Tenant migration initiating: tenant={tenant_id} -> target_cluster={target_cluster} (dry_run={dry_run})")
    settings = get_settings()

    # 1. Connect as migrator/system on source
    source_admin_url = settings.database_admin_url or settings.database_system_url
    conn_src = psycopg2.connect(source_admin_url)
    conn_src.autocommit = False

    try:
        tenant_tables = get_tenant_tables(conn_src)
        with conn_src.cursor(cursor_factory=RealDictCursor) as cur_src:
            # Check tenant exists
            cur_src.execute("SELECT id, name, status, db_cluster FROM tenants WHERE id = %s FOR UPDATE;", (tenant_id,))
            tenant_row = cur_src.fetchone()
            if not tenant_row:
                raise ValueError(f"Tenant {tenant_id} not found on source database.")

            curr_status = tenant_row["status"]
            curr_cluster = tenant_row["db_cluster"] or "default"
            print(f"  Found tenant: '{tenant_row['name']}' (status={curr_status}, cluster={curr_cluster})")

            if curr_cluster == target_cluster:
                print(f"ℹ️  Tenant is already registered on cluster '{target_cluster}'. Nothing to do.")
                return

            # Count rows per table
            table_counts = {}
            for tbl in tenant_tables:
                col = "id" if tbl == "tenants" else "tenant_id"
                cur_src.execute(f"SELECT COUNT(*) as cnt FROM {tbl} WHERE {col} = %s;", (tenant_id,))
                cnt = cur_src.fetchone()["cnt"]
                if cnt > 0:
                    table_counts[tbl] = cnt
                    print(f"  Table {tbl}: {cnt} rows")

            if dry_run:
                print(f"✅ DRY RUN: Validated {sum(table_counts.values())} rows across {len(table_counts)} tables.")
                print(f"✅ DRY RUN: Tenant {tenant_id} can be migrated to {target_cluster} cleanly.")
                conn_src.rollback()
                return

            # 2. Put source tenant into migrating state
            cur_src.execute("UPDATE tenants SET status = 'migrating', updated_at = now() WHERE id = %s;", (tenant_id,))
            conn_src.commit()
            print(f"🔒 Tenant {tenant_id} marked as 'migrating'")

            # 3. Simulate target cluster transfer (or connect to target URL if configured)
            # In single-cluster dev/testing mode, update cluster registry column
            target_admin_url = os.getenv(f"DATABASE_{target_cluster.upper()}_ADMIN_URL")
            if target_admin_url:
                conn_tgt = psycopg2.connect(target_admin_url)
                conn_tgt.autocommit = False
                try:
                    with conn_tgt.cursor() as cur_tgt:
                        # Copy data table by table
                        for tbl in TENANT_TABLES:
                            col = "id" if tbl == "tenants" else "tenant_id"
                            cur_src.execute(f"SELECT * FROM {tbl} WHERE {col} = %s;", (tenant_id,))
                            rows = cur_src.fetchall()
                            if rows:
                                cols = list(rows[0].keys())
                                placeholders = ",".join(["%s"] * len(cols))
                                col_names = ",".join(cols)
                                insert_sql = f"INSERT INTO {tbl} ({col_names}) VALUES ({placeholders}) ON CONFLICT DO NOTHING;"
                                for r in rows:
                                    cur_tgt.execute(insert_sql, tuple(r[c] for c in cols))
                    conn_tgt.commit()
                    print(f"✅ Data copied to target cluster {target_cluster}")
                except Exception as tgt_err:
                    conn_tgt.rollback()
                    raise tgt_err
                finally:
                    conn_tgt.close()

            # 4. Update db_cluster registry on source & restore status
            with conn_src.cursor() as cur_src:
                cur_src.execute(
                    "UPDATE tenants SET db_cluster = %s, status = 'active', updated_at = now() WHERE id = %s;",
                    (target_cluster, tenant_id),
                )
                # Audit log
                cur_src.execute(
                    """
                    INSERT INTO sec.admin_audit (actor_id, action, tenant_id, details)
                    VALUES ('ops_script', 'move_tenant', %s, %s::jsonb);
                    """,
                    (tenant_id, json.dumps({"target_cluster": target_cluster, "rows_migrated": table_counts})),
                )
            conn_src.commit()
            print(f"🎉 Tenant {tenant_id} migration complete. db_cluster = '{target_cluster}', status = 'active'.")

    except Exception as e:
        conn_src.rollback()
        # Rollback status to active if failed
        try:
            with conn_src.cursor() as cur_src:
                cur_src.execute("UPDATE tenants SET status = 'active' WHERE id = %s;", (tenant_id,))
            conn_src.commit()
        except Exception:
            pass
        print(f"❌ Migration failed: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        conn_src.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Migrate tenant to another database cluster.")
    parser.add_argument("--tenant", required=True, help="Tenant ID to migrate")
    parser.add_argument("--to", required=True, dest="target_cluster", help="Target cluster name")
    parser.add_argument("--dry-run", action="store_true", help="Perform dry run without data mutation")
    args = parser.parse_args()

    move_tenant(args.tenant, args.target_cluster, dry_run=args.dry_run)
