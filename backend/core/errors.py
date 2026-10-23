from typing import Any, Dict, Optional
from fastapi import Request
from fastapi.responses import JSONResponse


class PlatformError(Exception):
    """
    Base domain error class for CartPilot.
    Standard error shape:
    {"error": {"code": "ERROR_CODE", "message": "...", "details": {...}}}
    """
    def __init__(
        self,
        *args: str,
        code: Optional[str] = None,
        message: Optional[str] = None,
        status_code: int = 400,
        details: Optional[Dict[str, Any]] = None,
    ):
        # Accepts PlatformError(code, message), PlatformError(message, code=...) and PlatformError("message").
        # (Several callers passed only a message positionally, which used to crash with a TypeError → HTTP 500.)
        if len(args) >= 2:
            code, message = args[0], args[1]
        elif len(args) == 1:
            if message is None:
                message = args[0]
            else:
                code = args[0]
        code = code or "BAD_REQUEST"
        message = message or code
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details = details or {}

    def to_dict(self) -> Dict[str, Any]:
        return {
            "error": {
                "code": self.code,
                "message": self.message,
                "details": self.details,
            }
        }


class NotFoundError(PlatformError):
    def __init__(self, message: str = "Resource not found", code: str = "NOT_FOUND", details: Optional[Dict[str, Any]] = None):
        super().__init__(code=code, message=message, status_code=404, details=details)


class UnauthorizedError(PlatformError):
    def __init__(self, message: str = "Authentication required", code: str = "UNAUTHORIZED", details: Optional[Dict[str, Any]] = None):
        super().__init__(code=code, message=message, status_code=401, details=details)


class ForbiddenError(PlatformError):
    def __init__(self, message: str = "Permission denied", code: str = "FORBIDDEN", details: Optional[Dict[str, Any]] = None):
        super().__init__(code=code, message=message, status_code=403, details=details)


class ConflictError(PlatformError):
    def __init__(self, message: str = "Resource conflict", code: str = "CONFLICT", details: Optional[Dict[str, Any]] = None):
        super().__init__(code=code, message=message, status_code=409, details=details)


class InsufficientStockError(PlatformError):
    def __init__(self, message: str = "Insufficient stock available", unavailable: Optional[list] = None):
        details = {"unavailable": unavailable or []}
        super().__init__(code="INSUFFICIENT_STOCK", message=message, status_code=409, details=details)


async def platform_error_handler(request: Request, exc: PlatformError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content=exc.to_dict())
