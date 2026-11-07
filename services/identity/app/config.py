import os
from functools import lru_cache


class Settings:
    def __init__(self):
        # Database connection defaults to dedicated svc_identity role
        self.database_url = os.getenv(
            "DATABASE_IDENTITY_URL",
            os.getenv("DATABASE_URL", "postgresql://svc_identity:svc_identity_secret_pass@localhost:5432/cartpilot")
        )
        self.jwt_secret = os.getenv("JWT_SECRET", "super-secret-jwt-key-replace-in-production")
        self.jwt_algorithm = os.getenv("JWT_ALGORITHM", "HS256")
        self.access_token_expire_minutes = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", str(60 * 24 * 7)))
        self.context_hmac_key = os.getenv("CONTEXT_HMAC_KEY", "c47p1l0t_s3cur3_hm4c_k3y_s1gn1ng_t0k3n_2026_01")
        self.auto_approve_tenants = os.getenv("AUTO_APPROVE_TENANTS", "true").lower() in ("true", "1")
        self.dev_otp_mode = os.getenv("DEV_OTP_MODE", "true").lower() in ("true", "1")
        self.bypass_customer_otp = os.getenv("BYPASS_CUSTOMER_OTP", "true").lower() in ("true", "1")
        self.service_token = os.getenv("SERVICE_TOKEN_IDENTITY", "cp_internal_identity_token_secret_2026")
        self.cors_origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",")]


@lru_cache()
def get_settings() -> Settings:
    return Settings()
