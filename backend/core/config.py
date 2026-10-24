import os
from functools import lru_cache
from typing import Optional
from dotenv import load_dotenv

# Ensure .env is loaded
load_dotenv()


class Settings:
    def __init__(self):
        # Database URLs
        self.database_url: str = os.getenv(
            "DATABASE_URL", "postgresql://cartpilot_app:cartpilot_pass@localhost:5432/cartpilot"
        )
        self.database_admin_url: Optional[str] = os.getenv(
            "DATABASE_ADMIN_URL", os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/cartpilot")
        )
        self.db_pool_max: int = int(os.getenv("DB_POOL_MAX", "20"))
        self.test_database_url: Optional[str] = os.getenv("TEST_DATABASE_URL")

        # Security & Auth
        self.jwt_secret: str = os.getenv("JWT_SECRET", "cartpilot-insecure-default-jwt-secret-key-32b")
        self.jwt_algorithm: str = os.getenv("JWT_ALGORITHM", "HS256")
        self.jwt_ttl_hours: int = int(os.getenv("JWT_TTL_HOURS", "12"))
        self.otp_dev_mode: bool = os.getenv("OTP_DEV_MODE", "true").lower() in ("true", "1", "yes")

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
