import os
from functools import lru_cache
from pydantic import BaseModel


class Settings(BaseModel):
    service_name: str = "copilot"
    port: int = int(os.getenv("PORT", "8004"))
    database_url: str = (
        os.getenv("DATABASE_COPILOT_URL")
        or os.getenv("DATABASE_URL")
        or "postgresql://svc_copilot:svc_copilot_secret_pass@localhost:5432/cartpilot"
    )
    identity_service_url: str = os.getenv("CP_IDENTITY_URL", "http://localhost:8001")
    service_token: str = os.getenv("CP_SERVICE_TOKEN", "cartpilot_internal_service_secret_2026")
    jwt_secret: str = os.getenv("JWT_SECRET", "super-secret-jwt-key-for-cartpilot-2026")
    jwt_algorithm: str = os.getenv("JWT_ALGORITHM", "HS256")
    context_hmac_key: str = os.getenv("CONTEXT_HMAC_KEY", "c47p1l0t_s3cur3_hm4c_k3y_s1gn1ng_t0k3n_2026_01")
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "")
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
    openai_api_key: str = os.getenv("OPENAI_API_KEY", "")
    openai_model: str = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
    qwen_api_key: str = os.getenv("QWEN_API_KEY", "")
    qwen_base_url: str = os.getenv("QWEN_BASE_URL", "")
    qwen_model: str = os.getenv("QWEN_MODEL", "qwen3.5:9b")
    ollama_host: str = os.getenv("OLLAMA_HOST", "http://127.0.0.1:11434")
    ollama_model: str = os.getenv("OLLAMA_MODEL", "qwen3.5:9b")
    ollama_think: bool = os.getenv("OLLAMA_THINK", "false").lower() in ("true", "1", "yes")
    llm_provider: str = os.getenv("LLM_PROVIDER", "qwen")


@lru_cache()
def get_settings() -> Settings:
    return Settings()
