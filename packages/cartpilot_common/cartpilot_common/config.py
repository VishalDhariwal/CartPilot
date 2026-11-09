import os
from functools import lru_cache
from typing import Optional
from dotenv import load_dotenv

# Ensure .env is loaded
load_dotenv()


class Settings:
    def __init__(self):
        # Database URLs (Role-Based Multi-Pool Architecture)
        self.database_url: str = os.getenv(
            "DATABASE_URL", "postgresql://svc_monolith:svc_monolith_secret_pass@localhost:5432/cartpilot"
        )
        self.database_customer_url: str = os.getenv(
            "DATABASE_CUSTOMER_URL", "postgresql://cp_customer:cp_customer_secret_pass@localhost:5432/cartpilot"
        )
        self.database_public_url: str = os.getenv(
            "DATABASE_PUBLIC_URL", "postgresql://cp_public:cp_public_secret_pass@localhost:5432/cartpilot"
        )
        self.database_system_url: str = os.getenv(
            "DATABASE_SYSTEM_URL", "postgresql://cp_system:cp_system_secret_pass@localhost:5432/cartpilot"
        )
        self.database_admin_url: Optional[str] = os.getenv(
            "DATABASE_ADMIN_URL", "postgresql://cp_migrator:cp_migrator_secret_pass@localhost:5432/cartpilot"
        )
        self.context_hmac_key: str = os.getenv(
            "CONTEXT_HMAC_KEY", "c47p1l0t_s3cur3_hm4c_k3y_s1gn1ng_t0k3n_2026_01"
        )
        self.db_pool_max: int = int(os.getenv("DB_POOL_MAX", "20"))
        self.test_database_url: Optional[str] = os.getenv("TEST_DATABASE_URL")

        # Security & Auth
        self.jwt_secret: str = os.getenv("JWT_SECRET", "cartpilot-insecure-default-jwt-secret-key-32b")
        self.jwt_algorithm: str = os.getenv("JWT_ALGORITHM", "HS256")
        self.jwt_ttl_hours: int = int(os.getenv("JWT_TTL_HOURS", "12"))
        self.otp_dev_mode: bool = os.getenv("OTP_DEV_MODE", "true").lower() in ("true", "1", "yes")
        self.bypass_customer_otp: bool = os.getenv("BYPASS_CUSTOMER_OTP", "true").lower() in ("true", "1", "yes")

        # Tenancy & Platform Flags
        self.auto_approve_tenants: bool = os.getenv("AUTO_APPROVE_TENANTS", "true").lower() in ("true", "1", "yes")
        self.enable_inprocess_workers: bool = os.getenv("ENABLE_INPROCESS_WORKERS", "false").lower() in ("true", "1", "yes")

        # Integrations
        self.razorpay_key_id: Optional[str] = os.getenv("RAZORPAY_KEY_ID")
        self.razorpay_key_secret: Optional[str] = os.getenv("RAZORPAY_KEY_SECRET")
        self.razorpay_webhook_secret: Optional[str] = os.getenv("RAZORPAY_WEBHOOK_SECRET")
        self.bypass_razorpay: bool = os.getenv("BYPASS_RAZORPAY", "true").lower() in ("true", "1", "yes")


@lru_cache()
def get_settings() -> Settings:
    return Settings()
