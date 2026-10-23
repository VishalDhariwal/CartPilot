import hashlib
import os
import sys
from pathlib import Path
from typing import Optional
import psycopg2
from dotenv import load_dotenv

# Ensure .env is loaded
load_dotenv()

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def get_migration_db_url(override_url: Optional[str] = None) -> str:
    if override_url:
        return override_url
    return os.getenv("DATABASE_ADMIN_URL") or os.getenv(
        "DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/cartpilot"
    )


def compute_checksum(content_bytes: bytes) -> str:
    return hashlib.sha256(content_bytes).hexdigest()


def run_migrations(db_url: Optional[str] = None) -> None:
    target_url = get_migration_db_url(db_url)
    print(f"🔄 [MIGRATE] Connecting to database: {target_url.split('@')[-1] if '@' in target_url else target_url}")

    conn = psycopg2.connect(target_url)
    try:
        # Step 1: Ensure schema_migrations table exists
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS schema_migrations (
                        filename TEXT PRIMARY KEY,
                        applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                        checksum TEXT NOT NULL
                    );
                    """
                )

        # Step 2: Retrieve already applied migrations
        applied_migrations = {}
        with conn:
            with conn.cursor() as cur:
                cur.execute("SELECT filename, checksum FROM schema_migrations;")
                for row in cur.fetchall():
                    applied_migrations[row[0]] = row[1]

        # Step 3: Discover migration files in lexical order
        if not MIGRATIONS_DIR.exists():
            raise FileNotFoundError(f"Migrations directory not found: {MIGRATIONS_DIR}")

        migration_files = sorted(MIGRATIONS_DIR.glob("*.sql"), key=lambda p: p.name)
        if not migration_files:
            print("ℹ️ [MIGRATE] No SQL migration files found.")
            return

        for mfile in migration_files:
            fname = mfile.name
            content_bytes = mfile.read_bytes()
            content_str = content_bytes.decode("utf-8")
            checksum = compute_checksum(content_bytes)

            if fname in applied_migrations:
                recorded_checksum = applied_migrations[fname]
                if recorded_checksum != checksum:
                    raise RuntimeError(
                        f"🚨 Checksum mismatch on already applied migration '{fname}'!\n"
                        f"Recorded: {recorded_checksum}\n"
                        f"Current:  {checksum}\n"
                        "Modifying previously applied migration files is forbidden."
                    )
                print(f"  ⏭️  Skipping already applied migration: {fname}")
                continue

            # Apply migration in its own transaction
            print(f"  ⚡ Applying migration: {fname}...")
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(content_str)
                        cur.execute(
                            """
                            INSERT INTO schema_migrations (filename, checksum, applied_at)
                            VALUES (%s, %s, now());
                            """,
                            (fname, checksum),
                        )
                print(f"  ✅ Successfully applied {fname}")
            except Exception as e:
                print(f"  ❌ Error applying migration {fname}: {e}")
                raise

        print("✨ [MIGRATE] All migrations are up to date.")

    finally:
        conn.close()


if __name__ == "__main__":
    db_arg = sys.argv[1] if len(sys.argv) > 1 else None
    run_migrations(db_arg)
