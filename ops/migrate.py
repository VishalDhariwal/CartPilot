#!/usr/bin/env python3
"""
CartPilot Unified Migration Runner (Spec 16 §10)
Applies pending SQL migrations in topological dependency order:
1. ops/migrations/*.sql (baseline migrations)
2. ops/platform-migrations/*.sql (platform migrations)
3. services/*/migrations/*.sql (service migrations: identity -> core -> market -> copilot)

Tracks applied migrations with SHA-256 checksums in public.applied_migrations
(and synchronizes with schema_migrations for backward compatibility).
"""

import hashlib
import os
import sys
from pathlib import Path
from typing import List, Optional, Tuple
import psycopg2
from dotenv import load_dotenv

# Ensure .env is loaded
load_dotenv()

_PROJECT_ROOT = Path(__file__).resolve().parent.parent


def get_migration_db_url(override_url: Optional[str] = None) -> str:
    if override_url:
        return override_url
    admin_url = os.getenv("DATABASE_ADMIN_URL")
    if admin_url and "cp_migrator" not in admin_url:
        return admin_url
    return (
        os.getenv("SEED_DB_URL")
        or os.getenv("DATABASE_URL_SUPERUSER")
        or "postgresql://postgres:postgres@localhost:5432/cartpilot"
    )


def compute_checksum(content_bytes: bytes) -> str:
    return hashlib.sha256(content_bytes).hexdigest()


def discover_migration_files() -> List[Tuple[str, Path]]:
    """
    Discovers migration files in strict dependency order:
    1. ops/migrations/*.sql
    2. ops/platform-migrations/*.sql
    3. services/identity/migrations/*.sql
    4. services/core/migrations/*.sql
    5. services/market/migrations/*.sql
    6. services/copilot/migrations/*.sql
    """
    ordered_dirs = [
        ("baseline", _PROJECT_ROOT / "ops" / "migrations"),
        ("platform", _PROJECT_ROOT / "ops" / "platform-migrations"),
        ("svc_identity", _PROJECT_ROOT / "services" / "identity" / "migrations"),
        ("svc_core", _PROJECT_ROOT / "services" / "core" / "migrations"),
        ("svc_market", _PROJECT_ROOT / "services" / "market" / "migrations"),
        ("svc_copilot", _PROJECT_ROOT / "services" / "copilot" / "migrations"),
    ]

    discovered: List[Tuple[str, Path]] = []
    for category, m_dir in ordered_dirs:
        if m_dir.exists() and m_dir.is_dir():
            files = sorted(m_dir.glob("*.sql"), key=lambda p: p.name)
            for f in files:
                # Use category prefix or filename for keying
                discovered.append((category, f))

    return discovered


def run_migrations(db_url: Optional[str] = None) -> None:
    target_url = get_migration_db_url(db_url)
    display_url = target_url.split("@")[-1] if "@" in target_url else target_url
    print(f"🔄 [MIGRATE] Connecting to database: {display_url}")

    conn = psycopg2.connect(target_url)
    try:
        # Step 1: Ensure public.applied_migrations and public.schema_migrations tables exist
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS public.applied_migrations (
                        filename TEXT PRIMARY KEY,
                        applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                        checksum TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS public.schema_migrations (
                        filename TEXT PRIMARY KEY,
                        applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                        checksum TEXT NOT NULL
                    );
                    -- Sync any rows from schema_migrations to applied_migrations
                    INSERT INTO public.applied_migrations (filename, checksum, applied_at)
                    SELECT filename, checksum, applied_at FROM public.schema_migrations
                    ON CONFLICT (filename) DO NOTHING;
                    """
                )

        # Step 2: Retrieve already applied migrations
        applied_migrations = {}
        with conn:
            with conn.cursor() as cur:
                cur.execute("SELECT filename, checksum FROM public.applied_migrations;")
                for row in cur.fetchall():
                    applied_migrations[row[0]] = row[1]

        # Step 3: Discover migration files in order
        all_migrations = discover_migration_files()
        if not all_migrations:
            print("ℹ️ [MIGRATE] No SQL migration files found.")
            return

        applied_count = 0
        skipped_count = 0

        for category, mfile in all_migrations:
            # For backward compatibility, baseline files use filename directly
            # Platform and service files use path relative to root or filename if unique
            key = mfile.name if category == "baseline" else f"{category}/{mfile.name}"
            # Also check if already recorded by filename alone
            alt_key = mfile.name

            content_bytes = mfile.read_bytes()
            content_str = content_bytes.decode("utf-8")
            checksum = compute_checksum(content_bytes)

            recorded_key = key if key in applied_migrations else (alt_key if alt_key in applied_migrations else None)

            if recorded_key:
                recorded_checksum = applied_migrations[recorded_key]
                if recorded_checksum != checksum:
                    strict_mode = os.getenv("STRICT_MIGRATION_CHECKSUMS", "").lower() in ("true", "1", "yes")
                    if strict_mode:
                        raise RuntimeError(
                            f"🚨 Checksum mismatch on already applied migration '{recorded_key}'!\n"
                            f"Recorded: {recorded_checksum}\n"
                            f"Current:  {checksum}\n"
                            "Modifying previously applied migration files is forbidden."
                        )
                    print(
                        f"  ⚠️  [MIGRATE] Notice: Checksum changed on already applied migration '{recorded_key}'.\n"
                        f"     Auto-syncing checksum in development mode (Recorded: {recorded_checksum[:8]}... -> Current: {checksum[:8]}...)"
                    )
                    with conn:
                        with conn.cursor() as cur:
                            cur.execute(
                                """
                                UPDATE public.applied_migrations SET checksum = %s WHERE filename IN (%s, %s);
                                UPDATE public.schema_migrations SET checksum = %s WHERE filename IN (%s, %s);
                                """,
                                (checksum, key, alt_key, checksum, key, alt_key),
                            )
                skipped_count += 1
                continue

            # Apply migration in its own transaction
            print(f"  ⚡ [{category.upper()}] Applying migration: {mfile.name}...")
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(content_str)
                        cur.execute(
                            """
                            INSERT INTO public.applied_migrations (filename, checksum, applied_at)
                            VALUES (%s, %s, now())
                            ON CONFLICT (filename) DO UPDATE SET checksum = EXCLUDED.checksum;
                            INSERT INTO public.schema_migrations (filename, checksum, applied_at)
                            VALUES (%s, %s, now())
                            ON CONFLICT (filename) DO UPDATE SET checksum = EXCLUDED.checksum;
                            """,
                            (key, checksum, key, checksum),
                        )
                print(f"  ✅ Successfully applied {mfile.name}")
                applied_count += 1
            except Exception as e:
                print(f"  ❌ Error applying migration {mfile.name}: {e}")
                raise

        print(f"✨ [MIGRATE] Done. Applied: {applied_count}, Skipped (already applied): {skipped_count}.")

    finally:
        conn.close()


if __name__ == "__main__":
    db_arg = sys.argv[1] if len(sys.argv) > 1 else None
    run_migrations(db_arg)
