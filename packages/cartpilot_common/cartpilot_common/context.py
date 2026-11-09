"""
Request and Tenancy Context Engine (Spec 16 §3.1 & §6).
Provides thread-safe request contextvars and verified DB context readers.
"""

from contextvars import ContextVar
from dataclasses import dataclass
from typing import Optional, Dict, Any
from cartpilot_common.errors import UnauthorizedError

# Request-scoped context variables
_current_tenant_id: ContextVar[Optional[str]] = ContextVar("current_tenant_id", default=None)
_current_request_id: ContextVar[Optional[str]] = ContextVar("current_request_id", default=None)
_current_store_id: ContextVar[Optional[str]] = ContextVar("current_store_id", default=None)
_current_user_id: ContextVar[Optional[str]] = ContextVar("current_user_id", default=None)
_current_role: ContextVar[Optional[str]] = ContextVar("current_role", default=None)


@dataclass
class RequestCtx:
    tenant_id: Optional[str] = None
    store_id: Optional[str] = None
    user_id: Optional[str] = None
    role: Optional[str] = None
    kind: str = "staff"
    aud: Optional[str] = None
    customer_id: Optional[str] = None
    raw_ctx: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "tenant_id": self.tenant_id,
            "store_id": self.store_id,
            "user_id": self.user_id,
            "role": self.role,
            "kind": self.kind,
            "aud": self.aud,
            "customer_id": self.customer_id,
        }


def get_current_tenant_id() -> Optional[str]:
    return _current_tenant_id.get()


def set_current_tenant_id(tenant_id: Optional[str]) -> None:
    _current_tenant_id.set(tenant_id)


def get_current_request_id() -> Optional[str]:
    return _current_request_id.get()


def set_current_request_id(request_id: Optional[str]) -> None:
    _current_request_id.set(request_id)


def get_current_store_id() -> Optional[str]:
    return _current_store_id.get()


def set_current_store_id(store_id: Optional[str]) -> None:
    _current_store_id.set(store_id)


def get_current_user_id() -> Optional[str]:
    return _current_user_id.get()


def set_current_user_id(user_id: Optional[str]) -> None:
    _current_user_id.set(user_id)


def get_current_role() -> Optional[str]:
    return _current_role.get()


def set_current_role(role: Optional[str]) -> None:
    _current_role.set(role)


def clear_request_context() -> None:
    _current_tenant_id.set(None)
    _current_request_id.set(None)
    _current_store_id.set(None)
    _current_user_id.set(None)
    _current_role.set(None)


def parse_signed_ctx_string(ctx_str: str) -> Dict[str, str]:
    """
    Parses a signed context string into a dictionary of tokens.
    Format: v1|tenant=<t>|store=<s>|user=<u>|role=<r>|kind=<k>|aud=<a>|exp=<e>|sig=<hex>
    """
    res = {}
    if not ctx_str:
        return res
    parts = ctx_str.split("|")
    for part in parts:
        if "=" in part:
            k, v = part.split("=", 1)
            res[k] = v if v != "-" else None
    return res


def read_db_context(conn, expected_aud: Optional[str] = None) -> RequestCtx:
    """
    Reads verified fields back from Postgres sec.ctx_*() functions.
    Ensures that the current connection has a valid verified context.
    Raises UnauthorizedError if expected_aud does not match (Spec 16 §3.1).
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT 
                sec.ctx_tenant(),
                sec.ctx_store(),
                sec.ctx_user(),
                sec.ctx_role(),
                sec.ctx_kind(),
                sec.ctx_aud(),
                sec.ctx_customer();
            """
        )
        row = cur.fetchone()
        if not row:
            raise UnauthorizedError("No verified context found in database session")
        
        # row can be tuple or dict depending on cursor_factory
        if isinstance(row, dict):
            tenant = row.get("ctx_tenant")
            store = row.get("ctx_store")
            user = row.get("ctx_user")
            role = row.get("ctx_role")
            kind = row.get("ctx_kind") or "staff"
            aud = row.get("ctx_aud")
            cust = row.get("ctx_customer")
        else:
            tenant, store, user, role, kind, aud, cust = row
            kind = kind or "staff"

        if expected_aud and aud and aud != expected_aud and aud != "monolith":
            raise UnauthorizedError(f"Context audience mismatch: expected '{expected_aud}', got '{aud}'")

        return RequestCtx(
            tenant_id=tenant,
            store_id=store,
            user_id=user,
            role=role,
            kind=kind,
            aud=aud,
            customer_id=cust,
        )
