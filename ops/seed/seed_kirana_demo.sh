#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Loads the "Sharma Super Kirana" demo store (60 days of history) into CartPilot.
# Safe to re-run: it wipes and rebuilds only the demo store.
#
#   ./ops/seed/seed_kirana_demo.sh                 # uses the docker compose "db" container
#   SEED_DB_URL=postgresql://postgres:postgres@localhost:5432/cartpilot ./ops/seed/seed_kirana_demo.sh
#
# Needs a superuser connection (postgres) and migrations already applied.
# -----------------------------------------------------------------------------
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SQL="$HERE/kirana_demo_seed.sql"

APP_ENV="${APP_ENV:-development}"
if [ "$APP_ENV" = "production" ] || [ "$APP_ENV" = "prod" ]; then
    echo "Refusing to seed demo data when APP_ENV=$APP_ENV" >&2
    exit 1
fi

DB_URL="${SEED_DB_URL:-${DATABASE_ADMIN_URL:-}}"
if [ -z "$DB_URL" ] && [ -f "$ROOT/.env" ]; then
    DB_URL=$(grep -E '^SEED_DB_URL=' "$ROOT/.env" | head -n 1 | cut -d '=' -f2- | tr -d '"' | tr -d "'" || true)
fi
if [ -z "$DB_URL" ] && command -v psql >/dev/null 2>&1; then
    if psql "postgresql://postgres:postgres@localhost:5432/cartpilot" -c '\q' >/dev/null 2>&1; then
        DB_URL="postgresql://postgres:postgres@localhost:5432/cartpilot"
    fi
fi

if [ -n "$DB_URL" ] && command -v psql >/dev/null 2>&1; then
    echo "Seeding Sharma Super Kirana via psql ($(echo "$DB_URL" | sed 's|.*@||'))..."
    psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$SQL"
else
    if docker compose version >/dev/null 2>&1; then
        DC="docker compose"
    else
        DC="docker-compose"
    fi
    COMPOSE_FILE="${COMPOSE_FILE:-$ROOT/docker-compose.yml}"
    echo "Seeding Sharma Super Kirana via the docker compose db container..."
    $DC -f "$COMPOSE_FILE" exec -T db \
        psql -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-cartpilot}" -v ON_ERROR_STOP=1 -q -f - < "$SQL"
fi

# Automatically refresh read models and flush Redis cache so app dashboards show today's data immediately
if [ -f "$ROOT/ops/scripts/rebuild_read_models.py" ]; then
    echo "Refreshing marketplace read models and flushing stale cache..."
    PYTHON_EXEC="python3"
    if [ -x "$ROOT/venv/bin/python" ]; then
        PYTHON_EXEC="$ROOT/venv/bin/python"
    fi
    "$PYTHON_EXEC" "$ROOT/ops/scripts/rebuild_read_models.py" || true
fi

echo
echo "Done. Store app login: owner@sharmakirana.in / Kirana@123"
echo "Other logins: manager@, raju@, pooja@sharmakirana.in (same password)"
