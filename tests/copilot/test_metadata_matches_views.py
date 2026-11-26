"""
Tests that COPILOT_SCHEMA metadata columns strictly match the PostgreSQL copilot.* view columns.
Spec 14 §11.3
"""

import os
import psycopg2
import pytest
from services.copilot.app.metadata import COPILOT_SCHEMA


def test_metadata_matches_views():
    db_url = os.getenv("DATABASE_URL", "postgresql://localhost:5432/cartpilot")
    try:
        conn = psycopg2.connect(db_url)
    except Exception as e:
        pytest.skip(f"Database not available for metadata view matching test: {e}")

    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT table_name, column_name
                FROM information_schema.columns
                WHERE table_schema = 'copilot'
                ORDER BY table_name, ordinal_position;
                """
            )
            rows = cur.fetchall()

        db_views: dict[str, set[str]] = {}
        for table_name, col_name in rows:
            v_key = f"copilot.{table_name}"
            if v_key not in db_views:
                db_views[v_key] = set()
            db_views[v_key].add(col_name)

        # Assert every view in metadata exists in database
        for view_name, meta in COPILOT_SCHEMA.items():
            assert view_name in db_views, f"View {view_name} defined in metadata does not exist in copilot schema!"

            meta_cols = {c["name"] for c in meta["columns"]}
            db_cols = db_views[view_name]

            # store_id is the internal multi-tenant partition key present on every view
            db_cols_without_store_id = db_cols - {"store_id"}

            missing_in_db = meta_cols - db_cols_without_store_id
            extra_in_db = db_cols_without_store_id - meta_cols

            assert not missing_in_db, f"Columns in metadata missing from DB view {view_name}: {missing_in_db}"
            assert not extra_in_db, f"Columns in DB view {view_name} missing from metadata: {extra_in_db}"

    finally:
        conn.close()
