import os
from functools import lru_cache


class Settings:
    def __init__(self):
        self.app_env = os.getenv("APP_ENV", "development").lower()
        self.is_production = self.app_env in ("production", "prod")

        # Database connection defaults to dedicated svc_identity role
        db_url = os.getenv(
            "DATABASE_IDENTITY_URL",
            os.getenv("DATABASE_URL", "postgresql://svc_identity:svc_identity_secret_pass@localhost:5432/cartpilot")
        )
        if self.is_production and "svc_identity_secret_pass" in db_url:
            raise RuntimeError("CRITICAL SECURITY ERROR: Default database password cannot be used in production!")
        self.database_url = db_url

        # JWT Secret & Signing
        insecure_jwt_defaults = (
            "super-secret-jwt-key-replace-in-production",
            "cartpilot-insecure-default-jwt-secret-key-32b",
            "change-me-to-a-secure-random-secret",
        )
        jwt_sec = os.getenv("JWT_SECRET")
        if self.is_production and (not jwt_sec or jwt_sec in insecure_jwt_defaults):
            raise RuntimeError("CRITICAL SECURITY ERROR: JWT_SECRET must be set to a secure random value in production!")
        self.jwt_secret = jwt_sec or "super-secret-jwt-key-replace-in-production"
        self.jwt_algorithm = os.getenv("JWT_ALGORITHM", "HS256")
        self.access_token_expire_minutes = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", str(60 * 24 * 7)))

        self.context_hmac_key = os.getenv("CONTEXT_HMAC_KEY", "c47p1l0t_s3cur3_hm4c_k3y_s1gn1ng_t0k3n_2026_01")
        self.auto_approve_tenants = os.getenv("AUTO_APPROVE_TENANTS", "true").lower() in ("true", "1")

        # OTP configuration (preserved for local dev bypass per user request)
        self.dev_otp_mode = os.getenv("DEV_OTP_MODE", "true").lower() in ("true", "1")
        self.bypass_customer_otp = os.getenv("BYPASS_CUSTOMER_OTP", "true").lower() in ("true", "1")

        # Service Token for Inter-Service Auth
        svc_tok = os.getenv("SERVICE_TOKEN_IDENTITY")
        if self.is_production and (not svc_tok or svc_tok == "cp_internal_identity_token_secret_2026"):
            raise RuntimeError("CRITICAL SECURITY ERROR: SERVICE_TOKEN_IDENTITY must be set to a secure random token in production!")
        self.service_token = svc_tok or "cp_internal_identity_token_secret_2026"

        # CORS Origins - restrict defaults so HttpOnly cookie credentials are valid
        default_origins = "http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173,http://127.0.0.1:3000"
        cors_raw = os.getenv("CORS_ORIGINS", default_origins)
        # Browsers reject credentials: include if origin is wildcard '*'
        self.cors_origins = [o.strip() for o in cors_raw.split(",") if o.strip() and o.strip() != "*"]
        if not self.cors_origins:
            self.cors_origins = ["http://localhost:5173", "http://localhost:3000"]


@lru_cache()
def get_settings() -> Settings:
    return Settings()
