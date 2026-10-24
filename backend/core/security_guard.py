"""
CartPilot Tenant Isolation Security Guard (Spec 15 §A7).

Executes startup and readiness probe self-tests:
1. Every table in public with a tenant_id column has RLS + FORCE RLS enabled and an app policy.
2. No policy definition in pg_policies references legacy 'bypass_rls'.
3. Runtime roles (cartpilot_app, cp_customer, cp_public) have NOBYPASSRLS, NOSUPERUSER, and own 0 tables.
4. cp_public has NO SELECT privilege on any physical table in schema 'public'.
5. Context HMAC key is configured.
"""

from typing import List, Optional
import psycopg2.extensions
from backend.core.config import get_settings
from backend.core.db import system_transaction


def run_security_guard_checks(conn: Optional[psycopg2.extensions.connection] = None) -> List[str]:
    """
    Runs all security isolation checks.
    Returns a list of failed check descriptions (empty list means all checks passed).
    """
    failures: List[str] = []
    settings = get_settings()

    # 0. HMAC key configured
    if not settings.context_hmac_key or len(settings.context_hmac_key) < 16:
        failures.append("hmac_key_missing_or_too_short: CONTEXT_HMAC_KEY must be >= 16 chars")

    def _execute_checks(active_conn):
        with active_conn.cursor() as cur:
            # 1. Verify every table in public with tenant_id has RLS + FORCE RLS + cartpilot_app policy
            cur.execute(
                """
                SELECT
                    c.relname,
                    c.relrowsecurity,
                    c.relforcerowsecurity,
                    EXISTS (
                        SELECT 1 FROM pg_policy pol
                        WHERE pol.polrelid = c.oid
                        AND (
                            0 = ANY(pol.polroles)
                            OR (SELECT oid FROM pg_roles WHERE rolname = 'cartpilot_app') = ANY(pol.polroles)
                        )
                    ) as has_app_policy
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                JOIN pg_attribute a ON a.attrelid = c.oid
                WHERE n.nspname = 'public'
                  AND c.relkind = 'r'
                  AND a.attname = 'tenant_id'
                  AND NOT a.attisdropped;
                """
            )
            tables = cur.fetchall()
            for t in tables:
                table_name = t["relname"]
                if not t["relrowsecurity"]:
                    failures.append(f"rls_disabled:{table_name}")
                if not t["relforcerowsecurity"]:
                    failures.append(f"force_rls_missing:{table_name}")
                if not t["has_app_policy"]:
                    failures.append(f"missing_app_policy:{table_name}")

            # 2. Verify no policy definition in pg_policies contains 'bypass_rls'
            cur.execute(
                """
                SELECT schemaname, tablename, policyname
                FROM pg_policies
                WHERE (qual ILIKE '%bypass_rls%' OR with_check ILIKE '%bypass_rls%');
                """
            )
            dirty_policies = cur.fetchall()
            for p in dirty_policies:
                failures.append(f"bypass_rls_policy_found:{p['schemaname']}.{p['tablename']}.{p['policyname']}")

            # 3. Verify runtime connection roles have NOBYPASSRLS, NOSUPERUSER, own 0 tables
            expected_roles = {"cartpilot_app", "cp_customer", "cp_public"}
            cur.execute(
                """
                SELECT rolname, rolsuper, rolbypassrls
                FROM pg_roles
                WHERE rolname IN ('cartpilot_app', 'cp_customer', 'cp_public');
                """
            )
            found_roles = {r["rolname"]: r for r in cur.fetchall()}
            for rname in expected_roles:
                if rname not in found_roles:
                    failures.append(f"role_missing:{rname}")
                else:
                    role_info = found_roles[rname]
                    if role_info["rolsuper"]:
                        failures.append(f"role_is_superuser:{rname}")
                    if role_info["rolbypassrls"]:
                        failures.append(f"role_has_bypassrls:{rname}")

            cur.execute(
                """
                SELECT schemaname, tablename, tableowner
                FROM pg_tables
                WHERE tableowner IN ('cartpilot_app', 'cp_customer', 'cp_public')
                  AND schemaname NOT IN ('pg_catalog', 'information_schema');
                """
            )
            owned_tables = cur.fetchall()
            for ot in owned_tables:
                failures.append(f"table_owned_by_app_role:{ot['schemaname']}.{ot['tablename']}(owner={ot['tableowner']})")

            # 4. Verify cp_public cannot SELECT from any table in public
            cur.execute(
                """
                SELECT c.relname
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public'
                  AND c.relkind = 'r'
                  AND has_table_privilege('cp_public', c.oid, 'SELECT');
                """
            )
            leaked_public = cur.fetchall()
            for lp in leaked_public:
                failures.append(f"cp_public_can_select_public_table:{lp['relname']}")

    if conn is not None:
        _execute_checks(conn)
    else:
        with system_transaction() as sys_conn:
            _execute_checks(sys_conn)

    return failures
