#!/usr/bin/env bash
# =============================================================================
# CartPilot Control Plane - bootstrap.sh (Spec 16 §10)
# Unified management script for development, CI/CD, and local operations.
# =============================================================================

set -e

# ANSI Color Codes
BOLD="\033[1m"
GREEN="\033[0;32m"
RED="\033[0;31m"
YELLOW="\033[0;33m"
CYAN="\033[0;36m"
MAGENTA="\033[0;35m"
RESET="\033[0m"

# Resolve script directory (Project Root)
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_ROOT"

# Resolve Python executable
if [ -f "$PROJECT_ROOT/venv/bin/python" ]; then
    PYTHON_CMD="$PROJECT_ROOT/venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
    PYTHON_CMD="python3"
elif command -v python >/dev/null 2>&1; then
    PYTHON_CMD="python"
else
    PYTHON_CMD="python3"
fi

# Resolve Docker Compose command
if docker compose version >/dev/null 2>&1; then
    DOCKER_COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
    DOCKER_COMPOSE="docker-compose"
else
    DOCKER_COMPOSE="docker compose"
fi

COMPOSE_FILE="docker-compose.yml"

# -----------------------------------------------------------------------------
# Command: doctor
# -----------------------------------------------------------------------------
cmd_doctor() {
    echo -e "${BOLD}${CYAN}CartPilot Doctor - Pre-flight Health & Environment Check${RESET}"
    echo -e "============================================================"
    local fail_count=0
    local warn_count=0

    # Helper function for printing check status
    print_check() {
        local status="$1"
        local item="$2"
        local detail="$3"
        if [ "$status" = "PASS" ]; then
            echo -e "  [${GREEN} PASS ${RESET}] ${BOLD}${item}${RESET}: ${detail}"
        elif [ "$status" = "WARN" ]; then
            echo -e "  [${YELLOW} WARN ${RESET}] ${BOLD}${item}${RESET}: ${detail}"
            warn_count=$((warn_count + 1))
        else
            echo -e "  [${RED} FAIL ${RESET}] ${BOLD}${item}${RESET}: ${detail}"
            fail_count=$((fail_count + 1))
        fi
    }

    # 1. Docker daemon check
    if command -v docker >/dev/null 2>&1; then
        if docker info >/dev/null 2>&1; then
            local docker_ver
            docker_ver=$(docker --version | awk '{print $3}' | tr -d ',')
            print_check "PASS" "Docker Daemon" "Running (Docker v${docker_ver})"
        else
            print_check "FAIL" "Docker Daemon" "Docker installed but daemon is NOT running"
        fi
    else
        print_check "FAIL" "Docker" "Docker is not installed or not in PATH"
    fi

    # 2. Docker Compose v2 check
    if $DOCKER_COMPOSE version >/dev/null 2>&1; then
        local compose_ver
        compose_ver=$($DOCKER_COMPOSE version | awk '{print $4}')
        print_check "PASS" "Docker Compose" "Available (${compose_ver})"
    else
        print_check "FAIL" "Docker Compose" "Docker Compose v2 not available"
    fi

    # 3. .env file & required keys check
    if [ -f "$PROJECT_ROOT/.env" ]; then
        local missing_keys=()
        for key in DATABASE_URL JWT_SECRET CONTEXT_HMAC_KEY REDIS_URL; do
            if ! grep -q "^${key}=" "$PROJECT_ROOT/.env"; then
                missing_keys+=("$key")
            fi
        done
        if [ ${#missing_keys[@]} -eq 0 ]; then
            print_check "PASS" "Environment Config (.env)" "All required keys present"
        else
            print_check "FAIL" "Environment Config (.env)" "Missing keys: ${missing_keys[*]}"
        fi
    else
        print_check "FAIL" "Environment Config (.env)" ".env file not found"
    fi

    # 4. Port availability checks
    local ports=(8000 8001 8002 8003 8004 8005 8006 8007 8008 8009 3000 5432 6379)
    local occupied_ports=()
    for port in "${ports[@]}"; do
        if lsof -i :"$port" >/dev/null 2>&1; then
            occupied_ports+=("$port")
        fi
    done

    if [ ${#occupied_ports[@]} -eq 0 ]; then
        print_check "PASS" "Port Availability" "All ports (8000-8009, 3000, 5432, 6379) are free"
    else
        # Inspect if occupied by CartPilot containers or local postgres
        local note="Occupied ports: ${occupied_ports[*]}"
        if [[ " ${occupied_ports[*]} " =~ " 5432 " ]]; then
            note="$note (5432 active - local or container Postgres)"
        fi
        print_check "WARN" "Port Availability" "$note"
    fi

    # 5. Free disk space (>= 5 GB)
    local free_gb
    if [[ "$OSTYPE" == "darwin"* ]]; then
        free_gb=$(df -k "$PROJECT_ROOT" | awk 'NR==2 {print int($4 / 1024 / 1024)}')
    else
        free_gb=$(df -BG "$PROJECT_ROOT" | awk 'NR==2 {print int($4)}')
    fi

    if [ "$free_gb" -ge 5 ]; then
        print_check "PASS" "Disk Space" "${free_gb} GB free (>= 5 GB required)"
    else
        print_check "FAIL" "Disk Space" "Only ${free_gb} GB free (< 5 GB required)"
    fi

    # 6. Python version (>= 3.11)
    if [ -x "$PYTHON_CMD" ]; then
        local py_ver
        py_ver=$("$PYTHON_CMD" -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')")
        local py_major py_minor
        py_major=$("$PYTHON_CMD" -c "import sys; print(sys.version_info.major)")
        py_minor=$("$PYTHON_CMD" -c "import sys; print(sys.version_info.minor)")
        if [ "$py_major" -eq 3 ] && [ "$py_minor" -ge 11 ]; then
            print_check "PASS" "Python" "v${py_ver} (${PYTHON_CMD})"
        else
            print_check "FAIL" "Python" "v${py_ver} found, but Python >= 3.11 is required"
        fi
    else
        print_check "FAIL" "Python" "Python executable not found at ${PYTHON_CMD}"
    fi

    # 7. Node.js version (>= 20)
    if command -v node >/dev/null 2>&1; then
        local node_ver
        node_ver=$(node -v | tr -d 'v')
        local node_major
        node_major=$(echo "$node_ver" | cut -d'.' -f1)
        if [ "$node_major" -ge 20 ]; then
            print_check "PASS" "Node.js" "v${node_ver} (>= 20 required)"
        else
            print_check "FAIL" "Node.js" "v${node_ver} found, but Node >= 20 is required"
        fi
    else
        print_check "WARN" "Node.js" "Node.js not found in PATH"
    fi

    echo -e "============================================================"
    if [ "$fail_count" -gt 0 ]; then
        echo -e "${RED}${BOLD}Doctor detected ${fail_count} failure(s) and ${warn_count} warning(s). Please address failures before booting.${RESET}"
        return 1
    elif [ "$warn_count" -gt 0 ]; then
        echo -e "${YELLOW}${BOLD}Doctor passed with ${warn_count} warning(s). Ready to boot.${RESET}"
        return 0
    else
        echo -e "${GREEN}${BOLD}Doctor: ALL CHECKS PASSED. Environment is 100% healthy.${RESET}"
        return 0
    fi
}

# -----------------------------------------------------------------------------
# Command: migrate
# -----------------------------------------------------------------------------
cmd_migrate() {
    echo -e "${BOLD}${CYAN}Running CartPilot Platform & Service Migrations...${RESET}"
    if [ -f "$PROJECT_ROOT/ops/scripts/setup_roles.py" ]; then
        echo -e "  🔐 Verifying platform database roles and keys..."
        "$PYTHON_CMD" "$PROJECT_ROOT/ops/scripts/setup_roles.py" || true
    fi
    "$PYTHON_CMD" "$PROJECT_ROOT/ops/migrate.py"
}

# -----------------------------------------------------------------------------
# Command: seed
# -----------------------------------------------------------------------------
cmd_seed() {
    # Guard: never run in production (Spec 16 §10)
    local app_env="${APP_ENV:-development}"
    if [ "$app_env" = "production" ] || [ "$APP_ENV" = "prod" ]; then
        echo -e "${RED}${BOLD}🚨 FATAL: Seeding is blocked in production environment (APP_ENV=${app_env}).${RESET}"
        return 1
    fi

    if [ "${1:-}" = "--python" ]; then
        echo -e "${BOLD}${CYAN}Seeding CartPilot Platform Data (old Python seed)...${RESET}"
        "$PYTHON_CMD" "$PROJECT_ROOT/ops/seed_platform_demo.py"
        return
    fi

    # Default: big demo kirana store with 60 days of history (ops/seed/kirana_demo_seed.sql)
    echo -e "${BOLD}${CYAN}Seeding demo store: Sharma Super Kirana...${RESET}"
    COMPOSE_FILE="$PROJECT_ROOT/$COMPOSE_FILE" bash "$PROJECT_ROOT/ops/seed/seed_kirana_demo.sh"
}

# -----------------------------------------------------------------------------
# Command: rebuild-read-models
# -----------------------------------------------------------------------------
cmd_rebuild_read_models() {
    echo -e "${BOLD}${CYAN}Rebuilding Market & Copilot Read Models...${RESET}"
    "$PYTHON_CMD" "$PROJECT_ROOT/ops/scripts/rebuild_read_models.py"
}

# -----------------------------------------------------------------------------
# Command: up
# -----------------------------------------------------------------------------
cmd_up() {
    local with_legacy=false
    local monolith_mode=false
    local compose_target="$COMPOSE_FILE"

    for arg in "$@"; do
        case "$arg" in
            --with-legacy)
                with_legacy=true
                export ENABLE_LEGACY_API="true"
                ;;
            --monolith)
                monolith_mode=true
                compose_target="docker-compose.monolith.yml"
                ;;
        esac
    done

    echo -e "${BOLD}${CYAN}Booting CartPilot Platform (Compose: ${compose_target})...${RESET}"

    if [ "$monolith_mode" = true ]; then
        echo -e "  🚀 Starting standalone monolith stack..."
        $DOCKER_COMPOSE -f "$compose_target" up -d db
        echo -e "  ⏳ Waiting for database healthcheck (30s max)..."
        local db_ready=false
        for i in {1..30}; do
            if $DOCKER_COMPOSE -f "$compose_target" ps db | grep -qi "healthy"; then
                db_ready=true
                break
            fi
            sleep 1
        done
        if [ "$db_ready" = false ]; then
            echo -e "${RED}❌ Database did not become healthy within 30s.${RESET}"
            return 1
        fi
        cmd_migrate
        $DOCKER_COMPOSE -f "$compose_target" up -d cartpilot worker
    else
        # Microservices / Gateway Foundation Mode (Spec 16 §10)
        echo -e "  1. Starting infrastructure (db + redis)..."
        $DOCKER_COMPOSE -f "$compose_target" up -d db redis

        echo -e "  2. Waiting for database and redis healthchecks (30s max)..."
        local infra_ready=false
        for i in {1..30}; do
            local db_h redis_h
            db_h=$($DOCKER_COMPOSE -f "$compose_target" ps db | grep -i "healthy" || true)
            redis_h=$($DOCKER_COMPOSE -f "$compose_target" ps redis | grep -i "healthy" || true)
            if [ -n "$db_h" ] && [ -n "$redis_h" ]; then
                infra_ready=true
                break
            fi
            sleep 1
        done

        if [ "$infra_ready" = false ]; then
            echo -e "${YELLOW}⚠️ Notice: Infra healthcheck timeout. Checking connectivity directly...${RESET}"
        fi

        echo -e "  3. Running pending migrations..."
        cmd_migrate

        echo -e "  4. Booting microservices and Traefik Gateway..."
        local image_tag="cartpilot:${CP_IMAGE_TAG:-dev}"
        if ! docker image inspect "$image_tag" >/dev/null 2>&1; then
            echo -e "  🔨 Building unified CartPilot image (${image_tag})..."
            docker build -t "$image_tag" -f "$PROJECT_ROOT/Dockerfile" "$PROJECT_ROOT"
        fi
        if [ "$with_legacy" = true ]; then
            $DOCKER_COMPOSE -f "$compose_target" --profile with-legacy up -d --no-build identity copilot market storeops inventory catalog procurement orders pos legacy gateway worker cartpilot-merchant
        else
            $DOCKER_COMPOSE -f "$compose_target" up -d --no-build identity copilot market storeops inventory catalog procurement orders pos gateway worker cartpilot-merchant
        fi
    fi

    # Readiness check (90s timeout)
    echo -e "  5. Verifying system readiness via Gateway (http://localhost:8000/readyz)..."
    local ready=false
    for i in {1..45}; do
        local status_code
        status_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8000/readyz 2>/dev/null || echo "000")
        if [ "$status_code" = "200" ]; then
            ready=true
            break
        fi
        sleep 2
    done

    if [ "$ready" = true ]; then
        echo -e "${GREEN}${BOLD}✨ CartPilot is UP and READY!${RESET}\n"
        echo -e "${CYAN}========================================================================${RESET}"
        echo -e "${BOLD}CartPilot Services Dashboard:${RESET}"
        echo -e "  • Gateway (Public Entrypoint): ${BOLD}http://localhost:8000${RESET}"
        echo -e "  • Merchant Admin Console:      ${BOLD}http://localhost:8000/admin${RESET}"
        echo -e "  • Point of Sale (POS):         ${BOLD}http://localhost:8000/pos${RESET}"
        echo -e "  • Marketplace Catalog:         ${BOLD}http://localhost:8000/api/market/catalog${RESET}"
        echo -e "  • Health & Readiness:          ${BOLD}http://localhost:8000/readyz${RESET}"
        echo -e "  • Legacy APIs:                 $([ "$with_legacy" = true ] && echo "${GREEN}ENABLED${RESET}" || echo "${YELLOW}DISABLED (use --with-legacy)${RESET}")"
        echo -e "${CYAN}========================================================================${RESET}"
    else
        echo -e "${RED}${BOLD}❌ Readiness check failed after 90s.${RESET}"
        if [ "$monolith_mode" = true ]; then
            $DOCKER_COMPOSE -f "$compose_target" logs --tail=30 cartpilot
        else
            $DOCKER_COMPOSE -f "$compose_target" logs --tail=30 gateway storeops
        fi
        return 1
    fi
}

# -----------------------------------------------------------------------------
# Command: down
# -----------------------------------------------------------------------------
cmd_down() {
    local remove_volumes=false
    for arg in "$@"; do
        if [ "$arg" = "--volumes" ] || [ "$arg" = "-v" ]; then
            remove_volumes=true
        fi
    done

    if [ "$remove_volumes" = true ]; then
        echo -e "${RED}${BOLD}⚠️  WARNING: You are about to DESTROY all database and Redis volumes!${RESET}"
        echo -e "All persistent data will be lost."
        read -r -p "Type 'DELETE' to confirm volume purge: " confirm
        if [ "$confirm" != "DELETE" ]; then
            echo -e "Aborting down --volumes. No volumes were removed."
            return 1
        fi
    fi

    echo -e "${BOLD}${CYAN}Shutting down CartPilot gracefully...${RESET}"
    echo -e "  1. Stopping Gateway..."
    $DOCKER_COMPOSE stop -t 5 gateway 2>/dev/null || true

    echo -e "  2. Stopping Workers..."
    $DOCKER_COMPOSE stop -t 10 worker 2>/dev/null || true

    echo -e "  3. Stopping Application Services (Identity + Copilot + Market + Monolith)..."
    $DOCKER_COMPOSE stop -t 10 identity copilot market cartpilot 2>/dev/null || true

    echo -e "  4. Stopping Data Stores..."
    $DOCKER_COMPOSE stop redis db 2>/dev/null || true

    if [ "$remove_volumes" = true ]; then
        $DOCKER_COMPOSE down -v --remove-orphans
        echo -e "${RED}🗑️ Containers and volumes removed.${RESET}"
    else
        $DOCKER_COMPOSE down --remove-orphans
        echo -e "${GREEN}🛑 CartPilot containers stopped.${RESET}"
    fi
}

# -----------------------------------------------------------------------------
# Command: restart
# -----------------------------------------------------------------------------
cmd_restart() {
    local svc="$1"
    if [ -z "$svc" ]; then
        echo -e "${RED}Usage: ./bootstrap.sh restart <service>${RESET}"
        return 1
    fi
    echo -e "${BOLD}${CYAN}Restarting service '${svc}'...${RESET}"
    $DOCKER_COMPOSE restart "$svc"
    echo -e "Waiting for readiness check..."
    sleep 3
    cmd_status
}

# -----------------------------------------------------------------------------
# Command: status
# -----------------------------------------------------------------------------
cmd_status() {
    echo -e "${BOLD}${CYAN}CartPilot Platform Status${RESET}"
    echo -e "============================================================"

    # 1. Container status
    if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
        echo -e "${BOLD}Containers:${RESET}"
        $DOCKER_COMPOSE ps || echo "  No compose containers found."
    else
        echo -e "  ${YELLOW}Docker daemon not reachable.${RESET}"
    fi

    # 2. Git Version
    local git_sha="local-dev"
    if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        git_sha=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
    fi
    echo -e "\n${BOLD}Service Version:${RESET} ${git_sha}"

    # 3. HTTP Health & Gateway probe
    local ready_code
    ready_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8000/readyz 2>/dev/null || echo "UNREACHABLE")
    if [ "$ready_code" = "200" ]; then
        echo -e "${BOLD}Gateway Readiness (/readyz):${RESET} ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Gateway Readiness (/readyz):${RESET} ${RED}${ready_code}${RESET}"
    fi

    local id_code
    id_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8001/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$id_code" = "200" ]; then
        echo -e "${BOLD}Identity Service (:8001):${RESET}      ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Identity Service (:8001):${RESET}      ${YELLOW}${id_code}${RESET}"
    fi

    local storeops_code
    storeops_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8002/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$storeops_code" = "200" ]; then
        echo -e "${BOLD}Store Ops Service (:8002):${RESET}      ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Store Ops Service (:8002):${RESET}      ${YELLOW}${storeops_code}${RESET}"
    fi

    local market_code
    market_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8003/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$market_code" = "200" ]; then
        echo -e "${BOLD}Marketplace Service (:8003):${RESET}   ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Marketplace Service (:8003):${RESET}   ${YELLOW}${market_code}${RESET}"
    fi

    local copilot_code
    copilot_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8004/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$copilot_code" = "200" ]; then
        echo -e "${BOLD}Copilot Service (:8004):${RESET}       ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Copilot Service (:8004):${RESET}       ${YELLOW}${copilot_code}${RESET}"
    fi

    local cat_code
    cat_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8005/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$cat_code" = "200" ]; then
        echo -e "${BOLD}Catalog Service (:8005):${RESET}       ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Catalog Service (:8005):${RESET}       ${YELLOW}${cat_code}${RESET}"
    fi

    local inv_code
    inv_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8006/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$inv_code" = "200" ]; then
        echo -e "${BOLD}Inventory Service (:8006):${RESET}     ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Inventory Service (:8006):${RESET}     ${YELLOW}${inv_code}${RESET}"
    fi

    local proc_code
    proc_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8009/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$proc_code" = "200" ]; then
        echo -e "${BOLD}Procurement Service (:8009):${RESET}   ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Procurement Service (:8009):${RESET}   ${YELLOW}${proc_code}${RESET}"
    fi

    local ord_code
    ord_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8008/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$ord_code" = "200" ]; then
        echo -e "${BOLD}Orders Service (:8008):${RESET}        ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}Orders Service (:8008):${RESET}        ${YELLOW}${ord_code}${RESET}"
    fi

    local pos_code
    pos_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8007/readyz 2>/dev/null || echo "STANDALONE/DOCKER")
    if [ "$pos_code" = "200" ]; then
        echo -e "${BOLD}POS Service (:8007):${RESET}           ${GREEN}200 OK${RESET}"
    else
        echo -e "${BOLD}POS Service (:8007):${RESET}           ${YELLOW}${pos_code}${RESET}"
    fi

    # 4. Outbox Lag, Worker Heartbeats, DLQ & Cross-Service Consistency (Spec 17 §4.8)
    if [ -x "$PYTHON_CMD" ]; then
        "$PYTHON_CMD" -c '
import json, os, psycopg2
from pathlib import Path
from dotenv import load_dotenv
load_dotenv()
db_url = os.getenv("DATABASE_URL")
if db_url:
    try:
        conn = psycopg2.connect(db_url, connect_timeout=3)
        with conn.cursor() as cur:
            # Outbox lag across all schemas
            lags = {}
            for s in ["identity", "storeops", "market", "catalog", "inventory", "procurement", "orders", "pos"]:
                try:
                    cur.execute(f"SELECT count(*) FROM {s}.outbox WHERE processed_at IS NULL;")
                    lags[s] = cur.fetchone()[0]
                except Exception:
                    conn.rollback()
                    lags[s] = 0
            total_lag = sum(lags.values())
            st_lag = lags.get("storeops", 0)
            cat_lag = lags.get("catalog", 0)
            inv_lag = lags.get("inventory", 0)
            proc_lag = lags.get("procurement", 0)
            ord_lag = lags.get("orders", 0)
            pos_lag = lags.get("pos", 0)
            i_lag = lags.get("identity", 0)
            m_lag = lags.get("market", 0)
            print(f"\033[1mOutbox Lag:\033[0m              {total_lag} pending (storeops: {st_lag}, catalog: {cat_lag}, inventory: {inv_lag}, procurement: {proc_lag}, orders: {ord_lag}, pos: {pos_lag}, identity: {i_lag}, market: {m_lag})")

            # Worker heartbeats
            cur.execute("SELECT name, EXTRACT(EPOCH FROM (NOW() - last_beat_at)) as age FROM platform.worker_heartbeats ORDER BY name;")
            rows = cur.fetchall()
            if rows:
                print("\033[1mWorker Heartbeats:\033[0m")
                for name, age in rows:
                    status_col = "\033[32m" if age is not None and age < 60 else "\033[33m"
                    age_str = f"{round(age, 1)}s ago" if age is not None else "No beat"
                    print(f"  • {name:<18} {status_col}{age_str}\033[0m")
            else:
                print("\033[1mWorker Heartbeats:\033[0m        \033[33mNo active heartbeats recorded\033[0m")
        conn.close()
    except Exception as e:
        print(f"\033[1mDatabase Stats:\033[0m          Could not query database ({e})")

# Redis DLQ inspection
redis_url = os.getenv("REDIS_URL", "redis://localhost:6379/0")
try:
    import redis
    r = redis.from_url(redis_url, socket_connect_timeout=1)
    dlq_count = r.xlen("cp.dlq")
    dlq_col = "\033[32m" if dlq_count == 0 else "\033[31m\033[1m"
    print(f"\033[1mDead Letter Queue (DLQ):\033[0m  {dlq_col}{dlq_count} messages in cp.dlq\033[0m")
except Exception:
    pass

# Cross-Service Consistency Status (Spec 17 §4.8)
status_file = Path(".cartpilot/consistency_status.json")
if status_file.exists():
    try:
        with open(status_file, "r") as f:
            cdata = json.load(f)
        status = cdata.get("status", "UNKNOWN")
        findings = cdata.get("total_findings", 0)
        ts = cdata.get("timestamp", "")[:19].replace("T", " ")
        status_col = "\033[32m" if status == "HEALTHY" or findings == 0 else "\033[33m"
        print(f"\033[1mConsistency Status:\033[0m       {status_col}{status} ({findings} findings at {ts} UTC)\033[0m")
    except Exception:
        pass
' 2>/dev/null || true
    fi
    echo -e "============================================================"
}

# -----------------------------------------------------------------------------
# Command: logs
# -----------------------------------------------------------------------------
cmd_logs() {
    local svc="$1"
    shift || true
    if [ -n "$svc" ] && [ "$svc" != "--since" ]; then
        $DOCKER_COMPOSE logs -f "$svc" "$@"
    else
        $DOCKER_COMPOSE logs -f "$@"
    fi
}

# -----------------------------------------------------------------------------
# Command: smoke
# -----------------------------------------------------------------------------
cmd_smoke() {
    local confirmed=false
    for arg in "$@"; do
        if [ "$arg" = "--yes" ] || [ "$arg" = "-y" ]; then
            confirmed=true
        fi
    done

    if [ "$confirmed" = false ]; then
        echo -e "${YELLOW}${BOLD}⚠️  Smoke Test Confirmation Required (Spec 16 §0 Ground Rules)${RESET}"
        echo -e "Running the smoke suite requires explicit confirmation."
        read -r -p "Run smoke tests now? (y/N): " answer
        if [[ ! "$answer" =~ ^[Yy]$ ]]; then
            echo "Smoke test cancelled."
            return 0
        fi
    fi

    echo -e "${BOLD}${CYAN}Running CartPilot Smoke Tests...${RESET}"
    # Verify Gateway route table
    "$PYTHON_CMD" "$PROJECT_ROOT/gateway/check_routes.py"

    # Verify Gateway health endpoint
    local health_code
    health_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8000/healthz 2>/dev/null || echo "000")
    if [ "$health_code" = "200" ]; then
        echo -e "  [${GREEN} PASS ${RESET}] Gateway /healthz: 200 OK"
    else
        echo -e "  [${RED} FAIL ${RESET}] Gateway /healthz: ${health_code}"
        return 1
    fi

    # Verify Gateway readiness endpoint
    local ready_code
    ready_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8000/readyz 2>/dev/null || echo "000")
    if [ "$ready_code" = "200" ]; then
        echo -e "  [${GREEN} PASS ${RESET}] Gateway /readyz: 200 OK"
    else
        echo -e "  [${RED} FAIL ${RESET}] Gateway /readyz: ${ready_code}"
        return 1
    fi

    echo -e "${GREEN}${BOLD}Smoke tests completed successfully.${RESET}"
}

# -----------------------------------------------------------------------------
# Main CLI Dispatcher
# -----------------------------------------------------------------------------
case "${1:-}" in
    doctor)
        cmd_doctor
        ;;
    up)
        shift
        cmd_up "$@"
        ;;
    down)
        shift
        cmd_down "$@"
        ;;
    restart)
        shift
        cmd_restart "$@"
        ;;
    migrate)
        cmd_migrate
        ;;
    seed)
        shift
        cmd_seed "$@"
        ;;
    status)
        cmd_status
        ;;
    logs)
        shift
        cmd_logs "$@"
        ;;
    rebuild-read-models)
        cmd_rebuild_read_models
        ;;
    smoke)
        shift
        cmd_smoke "$@"
        ;;
    *)
        echo -e "${BOLD}CartPilot Control Plane CLI${RESET}"
        echo -e "Usage: ./bootstrap.sh <command> [options]\n"
        echo -e "Commands:"
        echo -e "  ${BOLD}doctor${RESET}              Pre-flight validation of local environment"
        echo -e "  ${BOLD}up${RESET}                  Boot platform in dependency order (db, redis, migrate, apps)"
        echo -e "                      Options: --with-legacy, --monolith"
        echo -e "  ${BOLD}down${RESET}                Graceful shutdown (Option: --volumes)"
        echo -e "  ${BOLD}restart <svc>${RESET}       Restart a single service and await readiness"
        echo -e "  ${BOLD}migrate${RESET}             Execute baseline, platform, and service migrations"
        echo -e "  ${BOLD}seed${RESET}                Load the Sharma Super Kirana demo store (--python for the old seed)"
        echo -e "  ${BOLD}rebuild-read-models${RESET} Refresh marketplace and search read models"
        echo -e "  ${BOLD}status${RESET}              Display real-time health, containers, and queue lag"
        echo -e "  ${BOLD}logs [svc]${RESET}          Tail aggregated or service-specific logs"
        echo -e "  ${BOLD}smoke [--yes]${RESET}       Run smoke tests (guarded)"
        exit 1
        ;;
esac
