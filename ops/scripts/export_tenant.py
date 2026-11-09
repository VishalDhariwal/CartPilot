#!/usr/bin/env python3
"""
Tenant Data Export Script (Spec 15 §A8.2).
Exports all data for a tenant into CSV files inside a zip archive for DPDP/GDPR portability.
Usage:
    python -m ops.scripts.export_tenant --tenant <tenant_id> [--out <output_dir>]
"""

import argparse
import csv
import io
import os
import sys
import zipfile
from datetime import datetime
import psycopg2
from psycopg2.extras import RealDictCursor
from cartpilot_common.config import get_settings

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


def export_tenant(tenant_id: str, out_dir: str = "."):
    settings = get_settings()
    admin_url = settings.database_admin_url or settings.database_system_url
    conn = psycopg2.connect(admin_url)

    try:
        os.makedirs(out_dir, exist_ok=True)
        timestamp = datetime.utcnow().strftime("%Y%m%d_%H%M%S")
        zip_filename = os.path.join(out_dir, f"tenant_export_{tenant_id}_{timestamp}.zip")

        total_rows = 0
        exported_tables = 0
        tenant_tables = get_tenant_tables(conn)

        with zipfile.ZipFile(zip_filename, "w", zipfile.ZIP_DEFLATED) as zipf:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                # Verify tenant exists
                cur.execute("SELECT id, name FROM tenants WHERE id = %s;", (tenant_id,))
                trow = cur.fetchone()
                if not trow:
                    raise ValueError(f"Tenant {tenant_id} not found.")

                print(f"📦 Exporting tenant: {trow['name']} ({tenant_id})")

                for tbl in tenant_tables:
                    col = "id" if tbl == "tenants" else "tenant_id"
                    cur.execute(f"SELECT * FROM {tbl} WHERE {col} = %s;", (tenant_id,))
                    rows = cur.fetchall()

                    if not rows:
                        continue

                    exported_tables += 1
                    total_rows += len(rows)

                    sio = io.StringIO()
                    fieldnames = list(rows[0].keys())
                    writer = csv.DictWriter(sio, fieldnames=fieldnames)
                    writer.writeheader()
                    for r in rows:
                        # Convert complex types / dicts / datetimes to str
                        row_dict = {}
                        for k, v in r.items():
                            if isinstance(v, (dict, list)):
                                import json
                                row_dict[k] = json.dumps(v)
                            else:
                                row_dict[k] = str(v) if v is not None else ""
                        writer.writerow(row_dict)

                    zipf.writestr(f"{tbl}.csv", sio.getvalue())
                    print(f"  Exported {tbl}.csv ({len(rows)} rows)")

        print(f"✅ Tenant export successful: {zip_filename}")
        print(f"   Exported {total_rows} total rows across {exported_tables} tables.")
        return zip_filename

    finally:
        conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Export tenant data into a zip archive.")
    parser.add_argument("--tenant", required=True, help="Tenant ID to export")
    parser.add_argument("--out", default=".", help="Output directory for zip file")
    args = parser.parse_args()

    export_tenant(args.tenant, out_dir=args.out)
