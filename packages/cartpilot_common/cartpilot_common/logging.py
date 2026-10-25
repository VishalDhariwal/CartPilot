"""
Structured JSON Logging Engine (Spec 16 §8).
Outputs single-line JSON logs with zero PII (no names, phones, passwords, or payload bodies).
"""

from datetime import datetime
import json
import logging
import os
import sys
from typing import Any, Dict, Optional


class JSONFormatter(logging.Formatter):
    """Formats log records as single-line JSON objects."""
    def __init__(self, service_name: Optional[str] = None):
        super().__init__()
        self.service_name = service_name or os.getenv("CP_SERVICE", "monolith")

    def format(self, record: logging.LogRecord) -> str:
        # Check if record message is already a JSON string
        msg = record.getMessage()
        if msg.startswith("{") and msg.endswith("}"):
            try:
                parsed = json.loads(msg)
                if isinstance(parsed, dict) and "ts" in parsed and "service" in parsed:
                    return msg
            except Exception:
                pass

        log_entry: Dict[str, Any] = {
            "ts": datetime.utcnow().isoformat() + "Z",
            "level": record.levelname,
            "service": self.service_name,
            "logger": record.name,
            "msg": msg,
        }

        # Include custom extra fields if attached to record
        for key in ("request_id", "tenant_id", "store_id", "user_id", "route", "method", "status", "ms"):
            val = getattr(record, key, None)
            if val is not None:
                log_entry[key] = val

        if record.exc_info:
            log_entry["exception"] = self.formatException(record.exc_info)

        return json.dumps(log_entry)


def get_logger(name: str, service_name: Optional[str] = None) -> logging.Logger:
    """Returns a configured logger emitting single-line JSON."""
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(JSONFormatter(service_name=service_name))
        logger.addHandler(handler)
        logger.setLevel(os.getenv("LOG_LEVEL", "INFO").upper())
        logger.propagate = False
    return logger


def format_access_log(
    service: str,
    request_id: Optional[str],
    route: str,
    method: str,
    status: int,
    ms: float,
    tenant_id: Optional[str] = None,
    store_id: Optional[str] = None,
    user_id: Optional[str] = None,
) -> str:
    """Emits a single-line JSON access log entry with zero PII."""
    level = "INFO"
    if status >= 500:
        level = "ERROR"
    elif status >= 400 or ms > 1000.0:
        level = "WARNING"

    log_entry = {
        "ts": datetime.utcnow().isoformat() + "Z",
        "level": level,
        "service": service,
        "request_id": request_id,
        "tenant_id": tenant_id,
        "store_id": store_id,
        "user_id": user_id,
        "route": route,
        "method": method,
        "status": status,
        "ms": round(ms, 2),
    }
    return json.dumps(log_entry)
