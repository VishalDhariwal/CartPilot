import os
from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent.parent


class Settings(BaseSettings):
    service_name: str = "vision"
    port: int = int(os.getenv("VISION_PORT", os.getenv("PORT", "8010")))

    database_url: str = os.getenv(
        "DATABASE_SYSTEM_URL",
        os.getenv(
            "DATABASE_URL",
            "postgresql://cp_system:cp_system_secret_pass@localhost:5432/cartpilot",
        ),
    )

    vision_service_token: str = os.getenv(
        "VISION_SERVICE_TOKEN",
        os.getenv("SERVICE_TOKEN", "cartpilot-internal-vision-token"),
    )

    # Apache-2.0 Detector Choice: 'rfdetr' (RFDETRNano/Small) or 'yolox'
    vision_detector: str = os.getenv("VISION_DETECTOR", "rfdetr").lower()
    rfdetr_variant: str = os.getenv("RFDETR_VARIANT", "nano").lower()  # nano | small
    rfdetr_weights_path: str = os.getenv("RFDETR_WEIGHTS_PATH", "")
    yolox_weights_path: str = os.getenv("YOLOX_WEIGHTS_PATH", "")
    detect_conf_threshold: float = float(os.getenv("VISION_DETECT_CONF", "0.34"))
    max_image_dim: int = int(os.getenv("VISION_MAX_DIM", "1280"))

    # Few-shot Apache-2.0 embedders (DINOv2 + SigLIP) & RapidOCR
    dinov2_model: str = os.getenv("DINOV2_MODEL", "facebook/dinov2-small")
    siglip_model: str = os.getenv("SIGLIP_MODEL", "google/siglip-base-patch16-224")
    enable_siglip: bool = os.getenv("VISION_ENABLE_SIGLIP", "true").lower() in ("1", "true", "yes")
    enable_ocr: bool = os.getenv("VISION_ENABLE_OCR", "true").lower() in ("1", "true", "yes")

    # Confidence tiers for highlighting doubtful / low-confidence scans
    high_confidence_threshold: float = float(os.getenv("VISION_HIGH_CONF", "0.78"))
    low_confidence_threshold: float = float(os.getenv("VISION_LOW_CONF", "0.60"))
    ambiguity_margin_threshold: float = float(os.getenv("VISION_AMBIGUITY_MARGIN", "0.06"))

    # Storage paths for enrolled product photos, cropped refs, FAISS indexes, & trained weights
    data_dir: str = os.getenv("VISION_DATA_DIR", str(_PROJECT_ROOT / "data" / "vision"))
    weights_dir: str = os.getenv("VISION_WEIGHTS_DIR", str(_PROJECT_ROOT / "services" / "vision" / "weights"))

    class Config:
        env_file = ".env"
        extra = "ignore"


@lru_cache()
def get_settings() -> Settings:
    return Settings()
