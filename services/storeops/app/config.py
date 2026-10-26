import os
from functools import lru_cache
from typing import Optional
from pydantic_settings import BaseSettings

OUTBOX_SCHEMA = "storeops"


class Settings(BaseSettings):
    service_name: str = "storeops"
    port: int = 8002
    cp_service_role: str = "svc_storeops"

    # Database
    database_url: str = os.getenv(
        "DATABASE_STOREOPS_URL",
        os.getenv(
            "DATABASE_CORE_URL",
            os.getenv(
                "DATABASE_URL",
                "postgresql://svc_storeops:svc_storeops_secret_pass@localhost:5432/cartpilot",
            ),
        ),
    )
    database_customer_url: str = os.getenv(
        "DATABASE_CUSTOMER_URL",
        "postgresql://cp_customer:cp_customer_secret_pass@localhost:5432/cartpilot",
    )
    database_system_url: str = os.getenv(
        "DATABASE_SYSTEM_URL",
        "postgresql://cp_system:cp_system_secret_pass@localhost:5432/cartpilot",
    )
    db_pool_max: int = int(os.getenv("DB_POOL_MAX", "25"))

    # Security & Context Signing
    context_hmac_key: str = os.getenv(
        "CONTEXT_HMAC_KEY", "c47p1l0t_s3cur3_hm4c_k3y_s1gn1ng_t0k3n_2026_01"
    )
    jwt_secret: str = os.getenv(
        "JWT_SECRET", "cartpilot-insecure-default-jwt-secret-key-32b"
    )
    jwt_algorithm: str = os.getenv("JWT_ALGORITHM", "HS256")
    jwt_ttl_hours: int = int(os.getenv("JWT_TTL_HOURS", "12"))

    # Services
    redis_url: str = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    cp_identity_url: str = os.getenv("CP_IDENTITY_URL", "http://identity:8001")
    pos_service_url: str = os.getenv("POS_SERVICE_URL", "http://pos:8007")
    catalog_service_url: str = os.getenv("CATALOG_SERVICE_URL", "http://catalog:8005")
    inventory_service_url: str = os.getenv("INVENTORY_SERVICE_URL", "http://inventory:8006")
    procurement_service_url: str = os.getenv("PROCUREMENT_SERVICE_URL", "http://procurement:8009")
    orders_service_url: str = os.getenv("ORDERS_SERVICE_URL", "http://orders:8008")

    class Config:
        env_file = ".env"
        extra = "ignore"


@lru_cache()
def get_settings() -> Settings:
    return Settings()
