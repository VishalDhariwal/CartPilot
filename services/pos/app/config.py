import os
from functools import lru_cache
from typing import Optional
from pydantic_settings import BaseSettings

OUTBOX_SCHEMA = "pos"


class Settings(BaseSettings):
    service_name: str = "pos"
    port: int = 8007
    cp_service_role: str = "svc_pos"

    # Database: defaults to dedicated svc_pos role
    database_url: str = os.getenv(
        "DATABASE_POS_URL",
        os.getenv(
            "DATABASE_URL",
            "postgresql://svc_pos:svc_pos_secret_pass@localhost:5432/cartpilot",
        ),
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

    # Remote Services
    inventory_service_url: str = os.getenv("INVENTORY_SERVICE_URL", "http://inventory:8006").rstrip("/")
    catalog_service_url: str = os.getenv("CATALOG_SERVICE_URL", "http://catalog:8005").rstrip("/")
    identity_service_url: str = os.getenv("CP_IDENTITY_URL", "http://identity:8001").rstrip("/")
    vision_service_url: str = os.getenv("VISION_SERVICE_URL", "http://host.docker.internal:8010").rstrip("/")
    vision_service_token: str = os.getenv(
        "VISION_SERVICE_TOKEN",
        os.getenv("SERVICE_TOKEN", "cartpilot-internal-vision-token"),
    )

    # Redis
    redis_url: str = os.getenv("REDIS_URL", "redis://localhost:6379/0")

    class Config:
        env_file = ".env"
        extra = "ignore"


@lru_cache()
def get_settings() -> Settings:
    return Settings()
