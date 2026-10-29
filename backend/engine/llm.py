"""
CartPilot Unified Resilient LLM Engine: Multi-Provider (Ollama / Gemma 3, OpenAI & Google Gemini)

Provides resilient multi-provider AI execution:
- Local Ollama support (e.g. Gemma 3) with JSON-schema grammar constraints and zero cloud cost.
- Automatic schema validation & error-feedback retry loop (up to 2 retries per provider).
- Primary / Secondary automatic failover between Ollama, OpenAI, and Gemini.
- Graceful degradation on persistent network or provider outages.
"""

import os
import json
import re
from typing import Optional, Type, TypeVar, Any
from pydantic import BaseModel, ValidationError
from dotenv import load_dotenv
import httpx

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
load_dotenv(os.path.join(BASE_DIR, ".env"))

T = TypeVar("T", bound=BaseModel)

# Preferred Gemini models in priority order (fastest stable models first)
GEMINI_MODELS = ["gemini-3-flash-preview", "gemini-3.6-flash", "gemini-3.1-flash-lite", "gemini-flash-latest"]
OPENAI_MODEL = "gpt-4o-mini"
OLLAMA_DEFAULT_MODEL = os.getenv("OLLAMA_MODEL", "gemma3")
MAX_STRUCTURED_RETRIES = 1
# Per model call. Was effectively unlimited before (the timeout never fired), so keep it generous.
LLM_CALL_TIMEOUT_SECONDS = float(os.getenv("LLM_CALL_TIMEOUT_SECONDS", "20"))
OLLAMA_TIMEOUT_SECONDS = float(os.getenv("OLLAMA_TIMEOUT_SECONDS", "90"))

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
    Allows passing 'gemma3' and matching 'gemma3:4b' or 'gemma3:latest'.
    """
    target = (requested_model or os.getenv("OLLAMA_MODEL") or OLLAMA_DEFAULT_MODEL).strip()
    try:
        with httpx.Client(timeout=2.0) as client:
            res = client.get(f"{host}/api/tags")
            if res.status_code == 200:
                models_info = res.json().get("models", [])
                model_names = [m.get("name", "") for m in models_info]
                # 1. Exact match
                if target in model_names:
                    return target
                if f"{target}:latest" in model_names:
                    return f"{target}:latest"
                # 2. Tag match (e.g. requested 'gemma3', tag is 'gemma3:4b')
                for name in model_names:
                    if name.startswith(f"{target}:") or name.split(":")[0] == target:
                        return name
                # 3. Match family keyword (e.g. gemma)
                if "gemma" in target.lower():
                    for name in model_names:
                        if "gemma" in name.lower():
                            return name
                if model_names:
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

def _run_with_timeout(fn, timeout_seconds=LLM_CALL_TIMEOUT_SECONDS):
    # Not a `with` block: leaving it waits for the worker thread, so a slow call was never cut off.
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


def get_available_providers() -> list[str]:
    """Returns list of configured and available AI providers."""
    providers = []
    if os.getenv("LLM_PROVIDER") == "ollama" or is_ollama_available():
        providers.append("ollama")
    if os.getenv("OPENAI_API_KEY"):
        providers.append("openai")
    if os.getenv("GEMINI_API_KEY"):
        providers.append("gemini")
    return providers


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
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            messages.append({"role": "user", "content": current_prompt})

            payload = {
                "model": target_model,
                "messages": messages,
                "format": schema_json,
                "stream": False,
                "options": {
                    "temperature": 0.1,
                    "num_ctx": 4096,
                    "num_predict": predict_tokens,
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
        "options": {
            "temperature": 0.3,
            "num_ctx": 4096,
            "num_predict": 512,
        },
    }

    def _do_call():
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(f"{host}/api/chat", json=payload)
            resp.raise_for_status()
            return resp.json()

    data = _run_with_timeout(_do_call, timeout_seconds=timeout + 5)
    return data.get("message", {}).get("content", "").strip()


def _call_openai_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES
) -> T:
    """Call OpenAI with beta.chat.completions.parse and automatic error-feedback retry loop."""
    from openai import OpenAI
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise ValueError("OPENAI_API_KEY is not set.")

    client = OpenAI(api_key=api_key)
    current_prompt = prompt
    last_err = None

    for attempt in range(max_retries + 1):
        try:
            messages = []
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            messages.append({"role": "user", "content": current_prompt})

            completion = client.beta.chat.completions.parse(
                model=OPENAI_MODEL,
                messages=messages,
                response_format=schema,
                temperature=0.2
            )
            parsed = completion.choices[0].message.parsed
            if parsed is None:
                raise LLMValidationError("OpenAI returned null parsed response.")
            return parsed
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
                raise LLMValidationError(f"OpenAI structured parsing failed after {max_retries+1} attempts: {last_err}") from last_err


def _call_gemini_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES
) -> T:
    """Call Google Gemini with structured JSON output enforced and error-feedback retry loop."""
    from google.genai import types

    client = get_gemini_client()
    schema_json = json.dumps(schema.model_json_schema(), indent=2)
    current_prompt = prompt
    last_err = None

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

        for model_name in GEMINI_MODELS:
            try:
                def _do_call(target_model=model_name):
                    return client.models.generate_content(
                        model=target_model,
                        contents=instruction,
                        config=types.GenerateContentConfig(
                            response_mime_type="application/json",
                            temperature=0.2
                        )
                    )
                response = _run_with_timeout(_do_call, timeout_seconds=LLM_CALL_TIMEOUT_SECONDS)
                raw_text = response.text.strip()
                # Clean possible markdown block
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

    raise LLMValidationError(f"Gemini generation failed across models {GEMINI_MODELS} after {max_retries+1} attempts: {last_err}")


def generate_structured(
    prompt: str,
    schema: Type[T],
    system_prompt: Optional[str] = None,
    preferred_provider: Optional[str] = None,
    max_retries: int = MAX_STRUCTURED_RETRIES,
    max_tokens: Optional[int] = None,
) -> T:
    """
    Generate structured Pydantic object with dual OpenAI and Gemini support + automatic failover and feedback retries.
    Now also supports local Ollama models (e.g. Gemma 3) with grammar-constrained schema generation.
    """
    openai_key = os.getenv("OPENAI_API_KEY")
    gemini_key = os.getenv("GEMINI_API_KEY")

    configured_pref = os.getenv("LLM_PROVIDER", "").lower()
    pref = (preferred_provider or configured_pref).lower()
    ollama_ready = pref == "ollama" or configured_pref == "ollama" or is_ollama_available()

    if pref == "ollama" or (not pref and configured_pref == "ollama") or (not pref and not openai_key and not gemini_key and ollama_ready):
        providers = ["ollama"]
        if gemini_key:
            providers.append("gemini")
        if openai_key:
            providers.append("openai")
    elif pref == "gemini" and gemini_key:
        providers = ["gemini", "openai"] if openai_key else ["gemini"]
    elif pref == "openai" and openai_key:
        providers = ["openai", "gemini"] if gemini_key else ["openai"]
    else:
        # Default priority: local Ollama if configured/available, otherwise cloud keys
        providers = []
        if ollama_ready:
            providers.append("ollama")
        if openai_key:
            providers.append("openai")
        if gemini_key:
            providers.append("gemini")
        if not providers:
            raise ValueError("No LLM provider configured. Set LLM_PROVIDER=ollama (with Ollama running) or configure GEMINI_API_KEY / OPENAI_API_KEY in .env.")

    errors = []
    for provider in providers:
        try:
            if provider == "ollama":
                return _call_ollama_structured(prompt, schema, system_prompt, max_retries=max_retries, max_tokens=max_tokens)
            elif provider == "openai":
                return _call_openai_structured(prompt, schema, system_prompt, max_retries=max_retries)
            elif provider == "gemini":
                return _call_gemini_structured(prompt, schema, system_prompt, max_retries=max_retries)
        except Exception as e:
            errors.append(f"[{provider}] {str(e)}")
            print(f"⚠️ Provider '{provider}' failed after retries: {e}. Falling back to next available provider...")

    raise LLMNonRecoverableError(f"All configured LLM providers failed: {'; '.join(errors)}")


def generate_text(
    prompt: str,
    system_prompt: Optional[str] = None,
    preferred_provider: Optional[str] = None
) -> str:
    """
    Generate natural language text with local Ollama, OpenAI, and Gemini support + automatic failover.
    """
    openai_key = os.getenv("OPENAI_API_KEY")
    gemini_key = os.getenv("GEMINI_API_KEY")

    configured_pref = os.getenv("LLM_PROVIDER", "").lower()
    pref = (preferred_provider or configured_pref).lower()
    ollama_ready = pref == "ollama" or configured_pref == "ollama" or is_ollama_available()

    if pref == "ollama" or (not pref and configured_pref == "ollama") or (not pref and not openai_key and not gemini_key and ollama_ready):
        providers = ["ollama"]
        if gemini_key:
            providers.append("gemini")
        if openai_key:
            providers.append("openai")
    elif pref == "gemini" and gemini_key:
        providers = ["gemini", "openai"] if openai_key else ["gemini"]
    elif pref == "openai" and openai_key:
        providers = ["openai", "gemini"] if gemini_key else ["openai"]
    else:
        providers = []
        if ollama_ready:
            providers.append("ollama")
        if openai_key:
            providers.append("openai")
        if gemini_key:
            providers.append("gemini")
        if not providers:
            raise ValueError("No LLM provider configured. Set LLM_PROVIDER=ollama (with Ollama running) or configure GEMINI_API_KEY / OPENAI_API_KEY in .env.")

    errors = []
    for provider in providers:
        try:
            if provider == "ollama":
                return _call_ollama_text(prompt, system_prompt)
            elif provider == "openai":
                from openai import OpenAI
                client = OpenAI(api_key=openai_key)
                msgs = []
                if system_prompt:
                    msgs.append({"role": "system", "content": system_prompt})
                msgs.append({"role": "user", "content": prompt})
                res = client.chat.completions.create(model=OPENAI_MODEL, messages=msgs, temperature=0.3)
                return res.choices[0].message.content or ""
            elif provider == "gemini":
                client = get_gemini_client()
                full = prompt
                if system_prompt:
                    full = f"{system_prompt}\n\n{prompt}"
                for m in GEMINI_MODELS:
                    try:
                        def _do_text_call(target_model=m):
                            return client.models.generate_content(model=target_model, contents=full)
                        res = _run_with_timeout(_do_text_call, timeout_seconds=LLM_CALL_TIMEOUT_SECONDS)
                        if res and res.text:
                            return res.text.strip()
                    except Exception:
                        continue
        except Exception as e:
            errors.append(f"[{provider}] {str(e)}")
            continue

    raise LLMNonRecoverableError(f"All LLM text providers failed: {'; '.join(errors)}")
