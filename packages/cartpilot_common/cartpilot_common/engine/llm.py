"""
CartPilot Unified Resilient LLM Engine: Multi-Provider (Qwen, OpenAI, Google Gemini & Ollama)

Provides resilient multi-provider AI execution:
- Qwen support:
  * Local Qwen via Ollama (e.g. qwen3.5:9b, qwen2.5:7b, qwen2.5-coder) with JSON-schema grammar constraints.
  * Cloud/Remote Qwen via DashScope or OpenAI-compatible endpoint (QWEN_API_KEY / DASHSCOPE_API_KEY / QWEN_BASE_URL).
- OpenAI support:
  * gpt-4o, gpt-4o-mini, o1-mini with beta.chat.completions.parse and JSON mode fallback.
  * Configurable OPENAI_MODEL and custom OPENAI_BASE_URL / OPENAI_API_BASE.
- Google Gemini support:
  * Official google.genai Client with structured response_mime_type="application/json".
  * Multi-model waterfall (gemini-3.8-flash, gemini-3.6-flash, gemini-2.5-flash, gemini-2.0-flash, gemini-1.5-flash).
- Universal capabilities:
  * Automatic schema validation & error-feedback retry loop (per provider).
  * Seamless primary / secondary failover across Qwen, OpenAI, Gemini, and Ollama.
  * Graceful degradation and zero-cost local privacy when running locally.
"""

import os
import json
import re
from typing import Optional, Type, TypeVar, Any, List
from pydantic import BaseModel, ValidationError
from dotenv import load_dotenv
import httpx

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
load_dotenv(os.path.join(BASE_DIR, ".env"))

T = TypeVar("T", bound=BaseModel)

# Provider identifiers
PROVIDER_QWEN = "qwen"
PROVIDER_OPENAI = "openai"
PROVIDER_GEMINI = "gemini"
PROVIDER_OLLAMA = "ollama"
SUPPORTED_PROVIDERS = [PROVIDER_QWEN, PROVIDER_OPENAI, PROVIDER_GEMINI, PROVIDER_OLLAMA]

# Default model definitions
DEFAULT_OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
DEFAULT_QWEN_MODEL = os.getenv("QWEN_MODEL") or os.getenv("OLLAMA_MODEL", "qwen3.5:9b")
DEFAULT_GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
OLLAMA_DEFAULT_MODEL = os.getenv("OLLAMA_MODEL") or os.getenv("QWEN_MODEL", "qwen3.5:9b")

# Preferred Gemini models in priority order
_raw_gemini_models = [
    DEFAULT_GEMINI_MODEL,
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-1.5-flash",
    "gemini-flash-latest",
]
GEMINI_MODELS = list(dict.fromkeys([m for m in _raw_gemini_models if m]))
OPENAI_MODEL = DEFAULT_OPENAI_MODEL

MAX_STRUCTURED_RETRIES = 1
LLM_CALL_TIMEOUT_SECONDS = float(os.getenv("LLM_CALL_TIMEOUT_SECONDS", "25"))
OLLAMA_TIMEOUT_SECONDS = float(os.getenv("OLLAMA_TIMEOUT_SECONDS", "120"))
# /set nothink mode: disables thinking tokens in Qwen / thinking models for ultra-fast generation
OLLAMA_THINK = os.getenv("OLLAMA_THINK", "false").lower() in ("true", "1", "yes")

_gemini_client = None


def get_gemini_client():
    global _gemini_client
    if _gemini_client is None:
        from google import genai
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise ValueError("GEMINI_API_KEY is not set.")
        _gemini_client = genai.Client(api_key=api_key)
    return _gemini_client


def get_ollama_host() -> str:
    """
    Returns Ollama endpoint host.
    Handles host resolution both on bare metal and inside Docker containers:
    inside a container, 'localhost' / '127.0.0.1' is remapped to 'host.docker.internal'
    so the container can reach Ollama running on the host OS.
    """
    host = os.getenv("OLLAMA_HOST") or os.getenv("OLLAMA_BASE_URL")
    inside_container = os.path.exists("/.dockerenv") or bool(os.getenv("CP_SERVICE"))
    if host:
        host = host.rstrip("/")
        if inside_container and ("localhost" in host or "127.0.0.1" in host):
            host = host.replace("localhost", "host.docker.internal").replace("127.0.0.1", "host.docker.internal")
        return host
    if inside_container:
        return "http://host.docker.internal:11434"
    return "http://127.0.0.1:11434"


def resolve_ollama_model(host: str, requested_model: Optional[str] = None) -> str:
    """
    Resolves requested model name against available tags in Ollama.
    Supports Qwen ('qwen', 'qwen3.5', 'qwen2.5', 'qwen2.5:7b'), Gemma, Llama, Mistral, DeepSeek, etc.
    If requested model is not found, dynamically auto-detects installed models,
    prioritizing Qwen models when available.
    """
    target = (requested_model or os.getenv("OLLAMA_MODEL") or os.getenv("QWEN_MODEL") or OLLAMA_DEFAULT_MODEL).strip()
    try:
        with httpx.Client(timeout=2.5) as client:
            res = client.get(f"{host}/api/tags")
            if res.status_code == 200:
                models_info = res.json().get("models", [])
                model_names = [m.get("name", "") for m in models_info]
                if not model_names:
                    return target

                # 1. Exact match
                if target in model_names:
                    return target
                if f"{target}:latest" in model_names:
                    return f"{target}:latest"

                # 2. Tag match (e.g. requested 'qwen3.5', tag is 'qwen3.5:9b')
                for name in model_names:
                    if name.startswith(f"{target}:") or name.split(":")[0] == target:
                        return name

                # 3. Model family keyword match (e.g. qwen, gemma, llama, mistral, deepseek)
                target_lower = target.lower()
                for family in ("qwen", "gemma", "llama", "mistral", "deepseek", "phi"):
                    if family in target_lower:
                        for name in model_names:
                            if family in name.lower():
                                return name

                # 4. If target is generic, auto, or not found, check if a Qwen model is installed
                for name in model_names:
                    if "qwen" in name.lower():
                        return name

                # 5. Fallback to first available model in Ollama
                return model_names[0]
    except Exception:
        pass
    return target


def is_ollama_available(timeout: float = 2.0) -> bool:
    """Returns True if local Ollama server is reachable."""
    try:
        host = get_ollama_host()
        with httpx.Client(timeout=timeout) as client:
            res = client.get(f"{host}/api/tags")
            return res.status_code == 200
    except Exception:
        return False


def is_qwen_available(timeout: float = 2.0) -> bool:
    """Returns True if Qwen is available via Cloud API (DashScope/compatible) or local Ollama."""
    if os.getenv("QWEN_API_KEY") or os.getenv("DASHSCOPE_API_KEY") or os.getenv("QWEN_BASE_URL"):
        return True
    try:
        host = get_ollama_host()
        with httpx.Client(timeout=timeout) as client:
            res = client.get(f"{host}/api/tags")
            if res.status_code == 200:
                models = [m.get("name", "").lower() for m in res.json().get("models", [])]
                return any("qwen" in m for m in models) or len(models) > 0
    except Exception:
        pass
    return False


def is_openai_available() -> bool:
    """Returns True if OpenAI API key is configured."""
    return bool(os.getenv("OPENAI_API_KEY"))


def is_gemini_available() -> bool:
    """Returns True if Google Gemini API key is configured."""
    return bool(os.getenv("GEMINI_API_KEY"))


def get_available_providers() -> List[str]:
    """Returns list of configured and available AI providers."""
    providers = []
    if is_qwen_available():
        providers.append(PROVIDER_QWEN)
    elif is_ollama_available():
        providers.append(PROVIDER_OLLAMA)
    if is_openai_available():
        providers.append(PROVIDER_OPENAI)
    if is_gemini_available():
        providers.append(PROVIDER_GEMINI)
    return providers


def _resolve_provider_order(preferred_provider: Optional[str] = None) -> List[str]:
    """Resolves ordered candidate providers based on configuration and availability."""
    configured_pref = os.getenv("LLM_PROVIDER", "").strip().lower()
    pref = (preferred_provider or configured_pref).strip().lower()

    if pref in ("qwen", "qwen-local", "qwen-cloud"):
        base_order = [PROVIDER_QWEN, PROVIDER_OPENAI, PROVIDER_GEMINI, PROVIDER_OLLAMA]
    elif pref in ("openai", "gpt"):
        base_order = [PROVIDER_OPENAI, PROVIDER_QWEN, PROVIDER_GEMINI, PROVIDER_OLLAMA]
    elif pref in ("gemini", "google"):
        base_order = [PROVIDER_GEMINI, PROVIDER_QWEN, PROVIDER_OPENAI, PROVIDER_OLLAMA]
    elif pref == "ollama":
        base_order = [PROVIDER_OLLAMA, PROVIDER_QWEN, PROVIDER_OPENAI, PROVIDER_GEMINI]
    else:
        # Default smart priority: Qwen / local first, then OpenAI, then Gemini
        base_order = [PROVIDER_QWEN, PROVIDER_OLLAMA, PROVIDER_OPENAI, PROVIDER_GEMINI]

    available = []
    for p in base_order:
        if p == PROVIDER_QWEN and is_qwen_available():
            available.append(p)
        elif p == PROVIDER_OLLAMA and is_ollama_available():
            available.append(p)
        elif p == PROVIDER_OPENAI and is_openai_available():
            available.append(p)
        elif p == PROVIDER_GEMINI and is_gemini_available():
            available.append(p)

    return available


def get_active_provider(preferred_provider: Optional[str] = None) -> str:
    """Returns the name of the currently active primary LLM provider."""
    providers = _resolve_provider_order(preferred_provider)
    if providers:
        return providers[0]
    return (preferred_provider or os.getenv("LLM_PROVIDER") or PROVIDER_QWEN).strip().lower()


def get_active_model(preferred_provider: Optional[str] = None) -> str:
    """Returns the name of the active model for the primary provider."""
    provider = get_active_provider(preferred_provider)
    if provider == PROVIDER_QWEN:
        if os.getenv("QWEN_API_KEY") or os.getenv("DASHSCOPE_API_KEY") or os.getenv("QWEN_BASE_URL"):
            return os.getenv("QWEN_MODEL", "qwen-plus")
        host = get_ollama_host()
        return resolve_ollama_model(host, os.getenv("QWEN_MODEL") or os.getenv("OLLAMA_MODEL") or "qwen3.5:9b")
    elif provider == PROVIDER_OLLAMA:
        host = get_ollama_host()
        return resolve_ollama_model(host, os.getenv("OLLAMA_MODEL") or "qwen3.5:9b")
    elif provider == PROVIDER_OPENAI:
        return os.getenv("OPENAI_MODEL", DEFAULT_OPENAI_MODEL)
    elif provider == PROVIDER_GEMINI:
        return os.getenv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL)
    return os.getenv("QWEN_MODEL") or os.getenv("OLLAMA_MODEL", "qwen3.5:9b")


def _run_with_timeout(fn, timeout_seconds=LLM_CALL_TIMEOUT_SECONDS):
    import concurrent.futures
    executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    try:
        return executor.submit(fn).result(timeout=timeout_seconds)
    finally:
        executor.shutdown(wait=False, cancel_futures=True)


class LLMValidationError(Exception):
    """Raised when structured LLM output fails schema validation."""
    pass


class LLMNonRecoverableError(Exception):
    """Raised when all providers and retries have failed to produce valid output."""
    pass


# ─── 1. OLLAMA / LOCAL PROVIDER ──────────────────────────────────────────────

def _call_ollama_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES,
    timeout_seconds: Optional[float] = None,
    max_tokens: Optional[int] = None,
) -> T:
    """Call local Ollama with JSON schema format constraint and automatic error-feedback retry loop."""
    host = get_ollama_host()
    target_model = resolve_ollama_model(host, model)
    timeout = timeout_seconds or OLLAMA_TIMEOUT_SECONDS
    schema_json = schema.model_json_schema()
    predict_tokens = max_tokens or (512 if getattr(schema, "__name__", "") == "AnswerOutput" else 2048)
    current_prompt = prompt
    last_err = None

    for attempt in range(max_retries + 1):
        try:
            messages = []
            sys_instruct = (system_prompt or "").strip()
            if sys_instruct:
                messages.append({"role": "system", "content": sys_instruct})
            messages.append({"role": "user", "content": current_prompt})

            payload = {
                "model": target_model,
                "messages": messages,
                "format": schema_json,
                "stream": False,
                "think": OLLAMA_THINK,  # /set nothink mode
                "options": {
                    "temperature": 0.1,
                    "num_ctx": 4096,
                    "num_predict": predict_tokens,
                    "think": OLLAMA_THINK,
                },
            }

            def _do_call():
                with httpx.Client(timeout=timeout) as client:
                    resp = client.post(f"{host}/api/chat", json=payload)
                    resp.raise_for_status()
                    return resp.json()

            data = _run_with_timeout(_do_call, timeout_seconds=timeout + 5)
            raw_text = data.get("message", {}).get("content", "").strip()

            if raw_text.startswith("```json"):
                raw_text = raw_text[7:]
            if raw_text.startswith("```"):
                raw_text = raw_text[3:]
            if raw_text.endswith("```"):
                raw_text = raw_text[:-3]
            raw_text = raw_text.strip()

            parsed_dict = json.loads(raw_text)
            return schema.model_validate(parsed_dict)
        except Exception as e:
            last_err = e
            if attempt < max_retries:
                print(f"⚠️ Ollama structured attempt #{attempt+1} failed: {e}. Retrying with error feedback...")
                current_prompt = (
                    f"{prompt}\n\n"
                    f"[ERROR FEEDBACK FOR RETRY #{attempt+1}]: Your previous response failed schema validation: {str(e)}. "
                    f"Ensure all required fields are present and data types strictly conform to the schema."
                )
            else:
                raise LLMValidationError(f"Ollama structured parsing failed after {max_retries+1} attempts with model '{target_model}': {last_err}") from last_err


def _call_ollama_text(
    prompt: str,
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
    timeout_seconds: Optional[float] = None
) -> str:
    """Call local Ollama for natural language text generation."""
    host = get_ollama_host()
    target_model = resolve_ollama_model(host, model)
    timeout = timeout_seconds or OLLAMA_TIMEOUT_SECONDS

    messages = []
    if system_prompt:
        messages.append({"role": "system", "content": system_prompt})
    messages.append({"role": "user", "content": prompt})

    payload = {
        "model": target_model,
        "messages": messages,
        "stream": False,
        "think": OLLAMA_THINK,  # /set nothink mode
        "options": {
            "temperature": 0.3,
            "num_ctx": 4096,
            "num_predict": 512,
            "think": OLLAMA_THINK,
        },
    }

    def _do_call():
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(f"{host}/api/chat", json=payload)
            resp.raise_for_status()
            return resp.json()

    data = _run_with_timeout(_do_call, timeout_seconds=timeout + 5)
    return data.get("message", {}).get("content", "").strip()


# ─── 2. QWEN PROVIDER (LOCAL OLLAMA OR CLOUD DASHSCOPE / OPENAI-COMPATIBLE) ──

def _call_qwen_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES,
    timeout_seconds: Optional[float] = None,
    max_tokens: Optional[int] = None,
) -> T:
    """
    Call Qwen for structured output.
    If cloud API (QWEN_API_KEY / DASHSCOPE_API_KEY / QWEN_BASE_URL) is set, routes via OpenAI-compatible client.
    Otherwise, routes to local Ollama with automatic Qwen model resolution.
    """
    cloud_key = os.getenv("QWEN_API_KEY") or os.getenv("DASHSCOPE_API_KEY")
    cloud_base = os.getenv("QWEN_BASE_URL")

    if cloud_key or cloud_base:
        target_model = model or os.getenv("QWEN_MODEL", "qwen-plus")
        base_url = cloud_base or "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
        return _call_openai_structured(
            prompt=prompt,
            schema=schema,
            system_prompt=system_prompt,
            model=target_model,
            api_key=cloud_key or "no-key",
            base_url=base_url,
            max_retries=max_retries,
        )

    # Local Ollama Qwen
    target_qwen = model or os.getenv("QWEN_MODEL") or os.getenv("OLLAMA_MODEL") or "qwen3.5:9b"
    return _call_ollama_structured(
        prompt=prompt,
        schema=schema,
        system_prompt=system_prompt,
        model=target_qwen,
        max_retries=max_retries,
        timeout_seconds=timeout_seconds,
        max_tokens=max_tokens,
    )


def _call_qwen_text(
    prompt: str,
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
    timeout_seconds: Optional[float] = None
) -> str:
    """Call Qwen for natural language text generation (cloud or local)."""
    cloud_key = os.getenv("QWEN_API_KEY") or os.getenv("DASHSCOPE_API_KEY")
    cloud_base = os.getenv("QWEN_BASE_URL")

    if cloud_key or cloud_base:
        target_model = model or os.getenv("QWEN_MODEL", "qwen-plus")
        base_url = cloud_base or "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
        return _call_openai_text(
            prompt=prompt,
            system_prompt=system_prompt,
            model=target_model,
            api_key=cloud_key or "no-key",
            base_url=base_url,
        )

    target_qwen = model or os.getenv("QWEN_MODEL") or os.getenv("OLLAMA_MODEL") or "qwen3.5:9b"
    return _call_ollama_text(
        prompt=prompt,
        system_prompt=system_prompt,
        model=target_qwen,
        timeout_seconds=timeout_seconds,
    )


# ─── 3. OPENAI PROVIDER ──────────────────────────────────────────────────────

def _call_openai_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES,
) -> T:
    """Call OpenAI with beta.chat.completions.parse, falling back to json_object mode if unsupported."""
    from openai import OpenAI
    resolved_key = api_key or os.getenv("OPENAI_API_KEY")
    if not resolved_key:
        raise ValueError("OPENAI_API_KEY is not set.")

    resolved_base = base_url or os.getenv("OPENAI_BASE_URL") or os.getenv("OPENAI_API_BASE")
    target_model = model or os.getenv("OPENAI_MODEL", DEFAULT_OPENAI_MODEL)

    client_kwargs = {"api_key": resolved_key}
    if resolved_base:
        client_kwargs["base_url"] = resolved_base

    client = OpenAI(**client_kwargs)
    current_prompt = prompt
    last_err = None

    for attempt in range(max_retries + 1):
        try:
            messages = []
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            messages.append({"role": "user", "content": current_prompt})

            # Attempt 1: Native structured output with .parse
            try:
                completion = client.beta.chat.completions.parse(
                    model=target_model,
                    messages=messages,
                    response_format=schema,
                    temperature=0.2,
                )
                parsed = completion.choices[0].message.parsed
                if parsed is not None:
                    return parsed
            except Exception as parse_err:
                # Fallback to json_object mode with Pydantic validation (for custom proxies/endpoints)
                schema_json = json.dumps(schema.model_json_schema(), indent=2)
                json_messages = list(messages)
                json_messages[0]["content"] = (
                    f"{messages[0]['content'] if len(messages) > 1 else ''}\n\n"
                    f"Respond ONLY in valid JSON conforming to this schema:\n{schema_json}"
                )
                raw_comp = client.chat.completions.create(
                    model=target_model,
                    messages=json_messages,
                    response_format={"type": "json_object"},
                    temperature=0.2,
                )
                raw_text = raw_comp.choices[0].message.content or "{}"
                return schema.model_validate(json.loads(raw_text))

        except Exception as e:
            last_err = e
            if attempt < max_retries:
                print(f"⚠️ OpenAI structured attempt #{attempt+1} failed: {e}. Retrying with error feedback...")
                current_prompt = (
                    f"{prompt}\n\n"
                    f"[ERROR FEEDBACK FOR RETRY #{attempt+1}]: Your previous response failed schema validation: {str(e)}. "
                    f"Please correct the output and return strictly valid JSON matching the schema."
                )
            else:
                raise LLMValidationError(f"OpenAI structured parsing failed after {max_retries+1} attempts with model '{target_model}': {last_err}") from last_err


def _call_openai_text(
    prompt: str,
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
) -> str:
    """Call OpenAI for natural language text generation."""
    from openai import OpenAI
    resolved_key = api_key or os.getenv("OPENAI_API_KEY")
    if not resolved_key:
        raise ValueError("OPENAI_API_KEY is not set.")

    resolved_base = base_url or os.getenv("OPENAI_BASE_URL") or os.getenv("OPENAI_API_BASE")
    target_model = model or os.getenv("OPENAI_MODEL", DEFAULT_OPENAI_MODEL)

    client_kwargs = {"api_key": resolved_key}
    if resolved_base:
        client_kwargs["base_url"] = resolved_base

    client = OpenAI(**client_kwargs)
    messages = []
    if system_prompt:
        messages.append({"role": "system", "content": system_prompt})
    messages.append({"role": "user", "content": prompt})

    res = client.chat.completions.create(model=target_model, messages=messages, temperature=0.3)
    return res.choices[0].message.content or ""


# ─── 4. GOOGLE GEMINI PROVIDER ───────────────────────────────────────────────

def _call_gemini_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES,
) -> T:
    """Call Google Gemini with structured JSON output enforced and error-feedback retry loop."""
    from google.genai import types

    client = get_gemini_client()
    schema_json = json.dumps(schema.model_json_schema(), indent=2)
    current_prompt = prompt
    last_err = None

    candidate_models = [model] if model else GEMINI_MODELS

    for attempt in range(max_retries + 1):
        full_prompt = current_prompt
        if system_prompt:
            full_prompt = f"System Instructions:\n{system_prompt}\n\nUser Request:\n{current_prompt}"

        instruction = (
            f"{full_prompt}\n\n"
            f"You MUST respond ONLY with valid JSON strictly conforming to this JSON schema:\n"
            f"```json\n{schema_json}\n```\n"
            f"Return ONLY raw JSON with no conversational prefix or markdown tags outside the JSON."
        )

        for model_name in candidate_models:
            try:
                def _do_call(target_model=model_name):
                    return client.models.generate_content(
                        model=target_model,
                        contents=instruction,
                        config=types.GenerateContentConfig(
                            response_mime_type="application/json",
                            temperature=0.2,
                        ),
                    )
                response = _run_with_timeout(_do_call, timeout_seconds=LLM_CALL_TIMEOUT_SECONDS)
                raw_text = response.text.strip()
                if raw_text.startswith("```json"):
                    raw_text = raw_text[7:]
                if raw_text.startswith("```"):
                    raw_text = raw_text[3:]
                if raw_text.endswith("```"):
                    raw_text = raw_text[:-3]
                raw_text = raw_text.strip()

                parsed_dict = json.loads(raw_text)
                return schema.model_validate(parsed_dict)
            except Exception as e:
                last_err = e
                continue

        if attempt < max_retries:
            print(f"⚠️ Gemini structured attempt #{attempt+1} failed: {last_err}. Retrying with error feedback...")
            current_prompt = (
                f"{prompt}\n\n"
                f"[ERROR FEEDBACK FOR RETRY #{attempt+1}]: Your previous response failed schema validation: {str(last_err)}. "
                f"Ensure all required fields are present and data types strictly conform to the schema."
            )

    raise LLMValidationError(f"Gemini generation failed across models {candidate_models} after {max_retries+1} attempts: {last_err}")


def _call_gemini_text(
    prompt: str,
    system_prompt: Optional[str] = None,
    model: Optional[str] = None,
) -> str:
    """Call Google Gemini for natural language text generation."""
    client = get_gemini_client()
    full = prompt
    if system_prompt:
        full = f"{system_prompt}\n\n{prompt}"

    candidate_models = [model] if model else GEMINI_MODELS
    for m in candidate_models:
        try:
            def _do_text_call(target_model=m):
                return client.models.generate_content(model=target_model, contents=full)
            res = _run_with_timeout(_do_text_call, timeout_seconds=LLM_CALL_TIMEOUT_SECONDS)
            if res and res.text:
                return res.text.strip()
        except Exception:
            continue

    raise LLMValidationError(f"Gemini text generation failed across models: {candidate_models}")


# ─── 5. UNIFIED ORCHESTRATION WITH MULTI-PROVIDER FAILOVER ───────────────────

def generate_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    preferred_provider: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES,
    max_tokens: Optional[int] = None,
) -> T:
    """
    Unified resilient structured generation with seamless primary/secondary failover.
    Supported providers: Qwen, OpenAI, Gemini, Ollama.
    """
    providers = _resolve_provider_order(preferred_provider)
    if not providers:
        raise ValueError(
            "No LLM provider available. Please ensure Ollama is running with Qwen (or another model), "
            "or set OPENAI_API_KEY, GEMINI_API_KEY, or QWEN_API_KEY in your .env file."
        )

    errors = []
    for provider in providers:
        try:
            if provider == PROVIDER_QWEN:
                return _call_qwen_structured(
                    prompt=prompt,
                    schema=schema,
                    system_prompt=system_prompt,
                    max_retries=max_retries,
                    max_tokens=max_tokens,
                )
            elif provider == PROVIDER_OPENAI:
                return _call_openai_structured(
                    prompt=prompt,
                    schema=schema,
                    system_prompt=system_prompt,
                    max_retries=max_retries,
                )
            elif provider == PROVIDER_GEMINI:
                return _call_gemini_structured(
                    prompt=prompt,
                    schema=schema,
                    system_prompt=system_prompt,
                    max_retries=max_retries,
                )
            elif provider == PROVIDER_OLLAMA:
                return _call_ollama_structured(
                    prompt=prompt,
                    schema=schema,
                    system_prompt=system_prompt,
                    max_retries=max_retries,
                    max_tokens=max_tokens,
                )
        except Exception as e:
            errors.append(f"[{provider}] {str(e)}")
            print(f"⚠️ Provider '{provider}' failed: {e}. Falling back to next available provider...")

    raise LLMNonRecoverableError(f"All configured LLM providers failed: {'; '.join(errors)}")


def generate_text(
    prompt: str,
    system_prompt: Optional[str] = None,
    preferred_provider: Optional[str] = None,
) -> str:
    """
    Unified text generation with seamless primary/secondary failover across Qwen, OpenAI, Gemini, and Ollama.
    """
    providers = _resolve_provider_order(preferred_provider)
    if not providers:
        raise ValueError(
            "No LLM provider available. Please ensure Ollama is running with Qwen (or another model), "
            "or set OPENAI_API_KEY, GEMINI_API_KEY, or QWEN_API_KEY in your .env file."
        )

    errors = []
    for provider in providers:
        try:
            if provider == PROVIDER_QWEN:
                return _call_qwen_text(prompt, system_prompt)
            elif provider == PROVIDER_OPENAI:
                return _call_openai_text(prompt, system_prompt)
            elif provider == PROVIDER_GEMINI:
                return _call_gemini_text(prompt, system_prompt)
            elif provider == PROVIDER_OLLAMA:
                return _call_ollama_text(prompt, system_prompt)
        except Exception as e:
            errors.append(f"[{provider}] {str(e)}")
            continue

    raise LLMNonRecoverableError(f"All LLM text providers failed: {'; '.join(errors)}")
