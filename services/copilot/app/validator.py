"""
AST Validator for Ask CartPilot Copilot.
Spec 14 §5:
Uses sqlglot (Postgres dialect) to strictly enforce single SELECT,
allow-listed copilot.* views, allowed columns, function allow-list,
cost guards, and rejects DML, DDL, comments, system tables, and set_config.
"""

import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Set
import sqlglot
from sqlglot import exp
from .metadata import COPILOT_SCHEMA, get_allowed_schema


class CopilotValidationError(Exception):
    """Raised when generated SQL fails AST validation."""
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass
class ValidatedQuery:
    sql: str
    views_used: List[str]
    columns_referenced: List[str]


# Functions permitted in user queries (Spec 14 §5.5)
# Includes both standard Postgres names and sqlglot canonical keys
ALLOWED_FUNCTIONS: Set[str] = {
    # Aggregates
    "count", "sum", "avg", "min", "max", "string_agg", "groupconcat", "bool_or", "bool_and",
    # Maths & Arithmetic
    "round", "abs", "ceil", "floor", "greatest", "least", "coalesce", "nullif",
    # Text
    "lower", "upper", "trim", "length", "initcap", "concat", "left", "right", "replace",
    "split_part", "splitpart", "position", "strposition",
    # Dates & Times
    "date_trunc", "timestamptrunc", "date_part", "extract", "to_char", "timetostr",
    "make_date", "age", "current_date", "currentdate", "now", "currenttimestamp",
    "localtimestamp",
    # Window functions
    "row_number", "rownumber", "rank", "dense_rank", "denserank", "lag", "lead",
    # Standard constructs
    "case", "cast", "trycast",
}

FORBIDDEN_FUNCTIONS: Set[str] = {
    "set_config", "current_setting", "pg_sleep", "dblink", "dblink_exec", "query_to_xml",
    "xpath", "random", "version", "inet_client_addr", "inet_server_addr", "lo_import",
    "lo_export", "lo_open", "pg_read_file", "pg_write_file", "pg_ls_dir",
}

FORBIDDEN_CAST_TYPES: Set[str] = {
    "bytea", "oid", "xid", "xid8", "txid", "tid", "cid", "pg_lsn", "pg_snapshot", "aclitem",
}

# System columns / identifiers that say nothing about the shop but a lot about the database
FORBIDDEN_IDENTIFIERS: Set[str] = {"ctid", "xmin", "xmax", "cmin", "cmax", "tableoid", "oid"}

MAX_SELECTS = 12        # SELECT blocks in the whole statement (UNION branches, CTEs, subqueries)
MAX_SET_OPERATIONS = 6  # UNION / INTERSECT / EXCEPT


def _node_types(*names: str) -> tuple:
    return tuple(getattr(exp, n) for n in names if hasattr(exp, n))


FORBIDDEN_NODE_TYPES = _node_types(
    "Insert", "Update", "Delete", "Merge", "Drop", "Create", "Alter", "AlterTable", "Command", "Transaction",
    "Commit", "Rollback", "Into", "TableSample", "Copy", "Set", "SetItem", "Grant", "Revoke", "Use", "Pragma",
    "Kill", "LoadData", "Truncate", "TruncateTable", "Analyze", "Describe", "Show", "Execute", "Cache",
    "Uncache", "Refresh", "Lock",
)


def _operator_nodes() -> tuple:
    names = [
        "Connector", "Binary", "Unary", "Predicate", "Not", "Paren", "Neg", "Case", "If",
        "Cast", "TryCast", "Interval", "Between", "In", "Is", "Like", "ILike", "Distinct",
        "Window", "Filter", "Ordered", "Bracket", "Alias",
    ]
    return tuple(getattr(exp, n) for n in names if hasattr(exp, n))


_OPERATOR_NODES = _operator_nodes()


def _get_subquery_nesting_depth(node: exp.Expression) -> int:
    """Calculates the maximum subquery / CTE nesting depth."""
    if not hasattr(node, "iter_expressions"):
        return 1
    depths = []
    for c in node.iter_expressions():
        d = _get_subquery_nesting_depth(c)
        if isinstance(c, (exp.Select, exp.Subquery)):
            d += 1
        depths.append(d)
    return max(depths) if depths else 1


def validate_query(
    sql_text: str,
    role: str = "owner",
    staff_can_see_money: bool = False,
) -> ValidatedQuery:
    """
    Validates a SQL query string against the allowed schema and security rules.
    Returns ValidatedQuery with normalized SQL and metadata.
    Raises CopilotValidationError on any violation.
    """
    if not sql_text or not sql_text.strip():
        raise CopilotValidationError("Query is empty.")

    raw = sql_text.strip()

    # 1. Basic hygiene
    if len(raw) > 4000:
        raise CopilotValidationError("Query exceeds maximum allowed length of 4000 characters.")

    # Reject comments
    if "--" in raw or "/*" in raw or "*/" in raw:
        raise CopilotValidationError("SQL comments are not allowed.")

    # Reject dollar-quoting
    if "$$" in raw:
        raise CopilotValidationError("Dollar-quoted strings are not allowed.")

    # Reject backslash escapes
    if "\\" in raw:
        raise CopilotValidationError("Backslash escape sequences are not allowed.")

    # Strip single trailing semicolon
    if raw.endswith(";"):
        raw = raw[:-1].strip()

    # Reject internal semicolons (multiple statements)
    if ";" in raw:
        raise CopilotValidationError("Multiple SQL statements are not allowed.")

    # 2. Parse using sqlglot (Postgres dialect)
    try:
        parsed = sqlglot.parse(raw, read="postgres")
    except Exception as e:
        raise CopilotValidationError(f"SQL parse error: {str(e)[:200]}")

    if not parsed or len(parsed) > 1:
        raise CopilotValidationError("Only a single SQL statement is allowed.")

    ast = parsed[0]
    if ast is None:
        raise CopilotValidationError("Could not parse SQL statement.")

    # Check for LOCK / FOR UPDATE / FOR SHARE
    for lock in ast.find_all(exp.Lock):
        raise CopilotValidationError("SELECT ... FOR UPDATE or FOR SHARE is forbidden.")
    if hasattr(ast, "args") and ast.args.get("locks"):
        raise CopilotValidationError("SELECT ... FOR UPDATE or FOR SHARE is forbidden.")

    # Check for forbidden statement types anywhere in the tree
    for forbidden in ast.find_all(*FORBIDDEN_NODE_TYPES):
        raise CopilotValidationError(f"Only reading is allowed ({forbidden.__class__.__name__} is forbidden).")

    # Size guards: how many SELECT blocks and set operations one question may run
    if len(list(ast.find_all(exp.Select))) > MAX_SELECTS:
        raise CopilotValidationError(f"Query is too large (more than {MAX_SELECTS} SELECT blocks).")
    if len(list(ast.find_all(exp.Union, exp.Intersect, exp.Except))) > MAX_SET_OPERATIONS:
        raise CopilotValidationError(f"Query is too large (more than {MAX_SET_OPERATIONS} UNION/INTERSECT/EXCEPT).")

    # Functions must be called by plain name: schema.function(...) could reach anything in the database
    for dot in ast.find_all(exp.Dot):
        if isinstance(dot.expression, (exp.Func, exp.Anonymous)) or isinstance(dot.this, (exp.Func, exp.Anonymous)):
            raise CopilotValidationError("Schema-qualified function calls are not allowed.")

    # System columns
    for ident in ast.find_all(exp.Identifier):
        name = (ident.name or "").lower()
        if name in FORBIDDEN_IDENTIFIERS or name.startswith("pg_"):
            raise CopilotValidationError(f"'{name}' is not available.")

    # Root must be a SELECT, Union, Intersect, or Except
    if not isinstance(ast, (exp.Select, exp.Union, exp.Intersect, exp.Except)):
        raise CopilotValidationError("Query must be a SELECT statement.")

    # Check WITH clauses (CTEs)
    ctes = list(ast.find_all(exp.CTE))
    if len(ctes) > 3:
        raise CopilotValidationError("Query exceeds the maximum allowed number of CTEs (3).")

    with_nodes = list(ast.find_all(exp.With))
    if any(w.args.get("recursive") for w in with_nodes) or re.search(r"\bwith\s+recursive\b", raw, re.IGNORECASE):
        raise CopilotValidationError("WITH RECURSIVE is not allowed.")

    cte_names: Set[str] = {c.alias_or_name.lower() for c in ctes if c.alias_or_name}

    # 3. Relations & View Qualification
    allowed_schema = get_allowed_schema(role, staff_can_see_money)
    allowed_views = set(allowed_schema.keys())
    short_view_map = {k.split(".")[-1]: k for k in allowed_views}

    views_used: Set[str] = set()

    for table in ast.find_all(exp.Table):
        t_name = table.name.lower()
        t_db = (table.db or "").lower()

        # Is it a CTE reference?
        if t_name in cte_names:
            continue

        # If schema is copilot
        if t_db == "copilot":
            full_name = f"copilot.{t_name}"
            if full_name in allowed_views:
                views_used.add(full_name)
            else:
                raise CopilotValidationError(f"View '{full_name}' is not in the allowed schema for your role.")
        elif not t_db:
            # Unqualified name: qualify to copilot if in short_view_map
            if t_name in short_view_map:
                full_name = short_view_map[t_name]
                table.set("db", exp.to_identifier("copilot"))
                views_used.add(full_name)
            else:
                raise CopilotValidationError(
                    f"Table or view '{t_name}' is not recognized. Only allowed views in schema 'copilot' can be used."
                )
        else:
            # Querying public, pg_catalog, information_schema, etc.
            raise CopilotValidationError(
                f"Access to schema '{t_db}' (table '{t_name}') is forbidden. Only views in the 'copilot' schema may be queried."
            )

    # 4. Disallowed SELECT * directly from views
    for sel in ast.find_all(exp.Select):
        has_star = any(
            isinstance(expr, exp.Star) or (isinstance(expr, exp.Column) and expr.name == "*")
            for expr in sel.expressions
        )
        if has_star:
            # Check what it selects from (from_ clause or joins)
            from_clause = sel.args.get("from_") or sel.find(exp.From)
            tables_in_sel: List[exp.Table] = []
            if from_clause and isinstance(from_clause.this, exp.Table):
                tables_in_sel.append(from_clause.this)
            for j in sel.find_all(exp.Join):
                if isinstance(j.this, exp.Table):
                    tables_in_sel.append(j.this)

            for tbl in tables_in_sel:
                tbl_name = tbl.name.lower()
                tbl_db = (tbl.db or "").lower()
                if tbl_name not in cte_names and (tbl_db == "copilot" or tbl_name in short_view_map):
                    raise CopilotValidationError(
                        "SELECT * directly from views is not permitted. Please specify the required columns explicitly."
                    )

    # 5. Columns validation & sensitive money checks
    can_see_money = role in ("owner", "manager") or staff_can_see_money
    all_money_columns: Set[str] = set()
    for v_meta in COPILOT_SCHEMA.values():
        for c in v_meta["columns"]:
            if c.get("money"):
                all_money_columns.add(c["name"].lower())

    columns_referenced: Set[str] = set()

    for col in ast.find_all(exp.Column):
        c_name = col.name.lower()
        if c_name == "*":
            continue
        columns_referenced.add(c_name)

        # Money column check
        if not can_see_money and c_name in all_money_columns:
            raise CopilotValidationError(f"Column '{c_name}' is not available to your role.")

    # 6. Function allow-list enforcement.
    # In sqlglot, operators (AND, OR, =, ILIKE, +, NOT, BETWEEN, IN, CASE, CAST …) are also Func
    # subclasses; they are SQL syntax, not function calls, so they are skipped here.
    for f in ast.find_all(exp.Func, exp.Anonymous):
        if not isinstance(f, exp.Anonymous) and isinstance(f, _OPERATOR_NODES):
            continue
        if isinstance(f, exp.Anonymous):
            raw_fn = (f.name or str(f.this) or "").lower()
        else:
            raw_fn = (f.key or f.__class__.__name__ or "").lower()

        # Check explicit forbidden
        if raw_fn in FORBIDDEN_FUNCTIONS or raw_fn.startswith("pg_") or raw_fn.startswith("lo_"):
            raise CopilotValidationError(f"Function '{raw_fn}' is forbidden.")

        if raw_fn not in ALLOWED_FUNCTIONS:
            # Check sql_name or class name as well
            sql_name = (f.sql_name().lower() if hasattr(f, "sql_name") else "")
            if sql_name in FORBIDDEN_FUNCTIONS or sql_name.startswith("pg_") or sql_name.startswith("lo_"):
                raise CopilotValidationError(f"Function '{sql_name}' is forbidden.")
            if sql_name not in ALLOWED_FUNCTIONS:
                raise CopilotValidationError(f"Function '{raw_fn}' is not permitted.")

    # 7. Cast target type check (reg* types turn text into object lookups; others expose internals)
    for cast in ast.find_all(exp.Cast, exp.TryCast):
        target_type = cast.to.sql().lower().strip('"')
        base = re.split(r"[\s(\[]", target_type, maxsplit=1)[0]
        if base.startswith("reg") or base in FORBIDDEN_CAST_TYPES or "." in base:
            raise CopilotValidationError(f"CAST to type '{target_type}' is not allowed.")

    # 8. Cost guards: joins, nesting depth, cross joins
    joins = list(ast.find_all(exp.Join))
    if len(joins) > 4:
        raise CopilotValidationError("Query exceeds maximum allowed joins (4).")

    for j in joins:
        # Every join needs a condition: CROSS JOIN and "FROM a, b" multiply rows and can swamp the database.
        has_on = j.args.get("on") is not None or j.args.get("using") is not None
        if not has_on:
            raise CopilotValidationError("Joins need an ON or USING condition (no CROSS JOIN or comma joins).")

    depth = _get_subquery_nesting_depth(ast)
    if depth > 4:
        raise CopilotValidationError("Query exceeds maximum allowed nesting depth (4).")

    # 9. Clean up invalid ORDER BY on ungrouped scalar aggregate queries
    for sel in ast.find_all(exp.Select):
        if sel.args.get("order") and not sel.args.get("group"):
            if any(e.find(exp.AggFunc) for e in sel.expressions):
                sel.set("order", None)

    # 10. Fix invalid SELECT column aliases referenced in WHERE clause
    for sel in ast.find_all(exp.Select):
        aliases = {}
        for e in sel.expressions:
            if isinstance(e, exp.Alias) and e.alias:
                aliases[e.alias.lower()] = e.this
        where = sel.args.get("where")
        if where and aliases:
            for col in list(where.find_all(exp.Column)):
                cname = col.name.lower()
                if cname in aliases and not col.table:
                    col.replace(aliases[cname].copy())

    # Generate normalized SQL (Postgres dialect)
    normalized_sql = ast.sql("postgres")

    return ValidatedQuery(
        sql=normalized_sql,
        views_used=sorted(list(views_used)),
        columns_referenced=sorted(list(columns_referenced)),
    )
