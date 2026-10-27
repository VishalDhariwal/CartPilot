"""
Marketplace Microservice Configuration (Spec 16 §2.1 & §2.3).
"""

from functools import lru_cache
from typing import Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    service_name: str = "market"
    port: int = 8003
    database_url: str = "postgresql://svc_market:svc_market_secret_pass@localhost:5432/cartpilot"
    redis_url: str = "redis://localhost:6379/0"

    jwt_secret: str = "cartpilot_super_secret_jwt_key_change_in_production_2026"
    jwt_algorithm: str = "HS256"

    # MCP Server settings
    mcp_enabled: bool = True
    cartpilot_merchant_key: str = "cartpilot_merchant_secret_key_v1"

    # AI Shopping Assistant
    openai_api_key: Optional[str] = None
    anthropic_api_key: Optional[str] = None
    assistant_model: str = "gpt-4o-mini"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


@lru_cache()
def get_settings() -> Settings:
    return Settings()
