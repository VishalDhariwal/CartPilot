"""
Local AI Search Support for CartPilot: Multilingual Tag Extraction & Dense Embeddings.
Uses local Qwen via Ollama for zero-cost multilingual / intent tag generation,
and local BGE-M3 for 1024-dimensional semantic embeddings.
"""

import os
import json
import logging
import re
from typing import Dict, Any, List, Optional
import httpx

logger = logging.getLogger("cartpilot.ai_search")

def get_ollama_host() -> str:
    """Resolve Ollama host across bare-metal and Docker environments."""
    host = os.getenv("OLLAMA_HOST") or os.getenv("OLLAMA_BASE_URL")
    inside_container = os.path.exists("/.dockerenv") or bool(os.getenv("CP_SERVICE"))
    if host:
        host = host.rstrip("/")
        if inside_container and ("localhost" in host or "127.0.0.1" in host):
            return host.replace("localhost", "host.docker.internal").replace("127.0.0.1", "host.docker.internal")
        return host
    if inside_container:
        return "http://host.docker.internal:11434"
    return "http://127.0.0.1:11434"


def get_qwen_model(host: Optional[str] = None) -> str:
    """Resolve Qwen model name from environment or Ollama tags."""
    target = os.getenv("QWEN_MODEL") or os.getenv("OLLAMA_MODEL") or "qwen3.5:9b"
    h = host or get_ollama_host()
    try:
        with httpx.Client(timeout=2.0) as client:
            res = client.get(f"{h}/api/tags")
            if res.status_code == 200:
                models = [m.get("name", "") for m in res.json().get("models", [])]
                if target in models:
                    return target
                # Check for prefix or tag match
                for m in models:
                    if m.startswith(target) or target.split(":")[0] in m:
                        return m
                # Check for any qwen model
                for m in models:
                    if "qwen" in m.lower():
                        return m
    except Exception:
        pass
    return target


def get_embedding_model() -> str:
    return os.getenv("EMBEDDING_MODEL", "bge-m3")


def extract_multilingual_tags(
    product_name: str,
    brand: Optional[str] = None,
    category: Optional[str] = None,
    description: Optional[str] = None
) -> Dict[str, Any]:
    """
    Use local Qwen to generate multilingual terms, transliterations, and intent keywords.
    Returns a dictionary of language arrays and intent keywords.
    """
    host = get_ollama_host()
    model = get_qwen_model(host)
    
    prompt = f"""You are an Indian Quick-Commerce Multilingual & Intent Search Intelligence Engine.
Your task is to generate search keywords, translations, regional synonyms, transliterations, and buyer intent keywords for this product:

Product Name: {product_name}
Brand: {brand or 'N/A'}
Category: {category or 'N/A'}
Description: {description or 'N/A'}

Rules:
1. Provide regional names in native scripts for:
   - "tags_hi": Hindi in Devanagari script (e.g. ["दूध", "ताज़ा दूध"])
   - "tags_ta": Tamil in Tamil script (e.g. ["பால்"])
   - "tags_te": Telugu in Telugu script (e.g. ["పాలు"])
   - "tags_mr": Marathi in Devanagari script (e.g. ["दूध"])
   - "tags_bn": Bengali in Bengali script (e.g. ["দুধ"])
   - "tags_gu": Gujarati in Gujarati script (e.g. ["દૂધ"])
   - "tags_kn": Kannada in Kannada script (e.g. ["ಹಾಲು"])
2. Provide "tags_hinglish": Romanized / phonetic colloquial spellings and typos (e.g. ["doodh", "dudh", "taza doodh", "gaay ka doodh", "milk"]).
3. Provide "intent_keywords": Colloquial problem-oriented phrases and shopping intent queries in English and Hinglish that shoppers would type when looking for this item.
   For example:
   - For mosquito repellent: ["macchar", "machhar", "mosquito bite", "macchar maarne ki machine", "dengue prevention", "all out", "good knight"]
   - For headache balm / paracetamol: ["sar dard", "headache", "bukhar", "fever", "pain relief", "thakavat"]
   - For milk / dairy: ["subah ki chai ke liye doodh", "coffee milk", "fresh cow milk", "breakfast"]
   - For detergent: ["kapde dhone ka powder", "stain removal", "surf", "washing"]

Return ONLY a valid JSON object with keys:
"tags_hi", "tags_hinglish", "tags_ta", "tags_te", "tags_mr", "tags_bn", "tags_gu", "tags_kn", "intent_keywords".
All values must be arrays of unique lowercase strings.
Do not include any explanation or markdown formatting."""

    empty_tags: Dict[str, Any] = {
        "tags_hi": [],
        "tags_hinglish": [],
        "tags_ta": [],
        "tags_te": [],
        "tags_mr": [],
        "tags_bn": [],
        "tags_gu": [],
        "tags_kn": [],
        "intent_keywords": []
    }

    ollama_think = os.getenv("OLLAMA_THINK", "false").lower() in ("true", "1", "yes")
    timeout_secs = float(os.getenv("OLLAMA_TIMEOUT_SECONDS", "120"))

    try:
        with httpx.Client(timeout=timeout_secs) as client:
            resp = client.post(
                f"{host}/api/chat",
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": "You output strictly JSON conforming to the requested schema."},
                        {"role": "user", "content": prompt}
                    ],
                    "format": "json",
                    "stream": False,
                    "think": ollama_think,
                    "options": {
                        "temperature": 0.1,
                        "think": ollama_think,
                        "num_predict": 1024
                    }
                }
            )
            if resp.status_code == 200:
                data = resp.json()
                content = data.get("message", {}).get("content", "").strip()
                # Clean up any surrounding markdown code block if present
                if content.startswith("```"):
                    content = re.sub(r"^```(?:json)?\n?", "", content)
                    content = re.sub(r"\n?```$", "", content)
                parsed = json.loads(content)
                result = {}
                for key in empty_tags.keys():
                    val = parsed.get(key, [])
                    if isinstance(val, list):
                        result[key] = [str(x).strip().lower() for x in val if x and str(x).strip()]
                    elif isinstance(val, str) and val.strip():
                        result[key] = [val.strip().lower()]
                    else:
                        result[key] = []
                return result
            else:
                logger.warning("Ollama chat returned status %d: %s", resp.status_code, resp.text)
    except Exception as e:
        logger.error("Failed to extract multilingual tags with Qwen: %s", e)

    return empty_tags


def generate_embedding(text: str) -> List[float]:
    """
    Generate 1024-dimensional embedding vector for query or product text
    using local BGE-M3 via Ollama.
    """
    if not text or not text.strip():
        return []
    
    host = get_ollama_host()
    model = get_embedding_model()

    try:
        with httpx.Client(timeout=15.0) as client:
            # 1. Try Ollama's modern /api/embed endpoint
            res = client.post(
                f"{host}/api/embed",
                json={"model": model, "input": text.strip()}
            )
            if res.status_code == 200:
                data = res.json()
                embeddings = data.get("embeddings", [])
                if embeddings and isinstance(embeddings[0], list):
                    return embeddings[0]
            
            # 2. Try legacy /api/embeddings endpoint
            res = client.post(
                f"{host}/api/embeddings",
                json={"model": model, "prompt": text.strip()}
            )
            if res.status_code == 200:
                data = res.json()
                embedding = data.get("embedding", [])
                if isinstance(embedding, list) and embedding:
                    return embedding
                
            logger.warning("Ollama embed returned %d: %s", res.status_code, res.text)
    except Exception as e:
        logger.error("Failed to generate embedding with Ollama model %s: %s", model, e)

    return []
