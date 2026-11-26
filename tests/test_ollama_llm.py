import os
from unittest.mock import patch, MagicMock
import pytest
from pydantic import BaseModel, Field

from cartpilot_common.engine.llm import (
    get_ollama_host,
    resolve_ollama_model,
    is_ollama_available,
    is_qwen_available,
    is_openai_available,
    is_gemini_available,
    get_available_providers,
    get_active_provider,
    get_active_model,
    _resolve_provider_order,
    _call_ollama_structured,
    _call_ollama_text,
    generate_structured,
    generate_text,
    LLMValidationError,
    LLMNonRecoverableError,
    PROVIDER_QWEN,
    PROVIDER_OPENAI,
    PROVIDER_GEMINI,
    PROVIDER_OLLAMA,
)
from services.copilot.app.prompt import CopilotLLMOutput, AnswerOutput


class ItemSchema(BaseModel):
    name: str = Field(description="Name of the item")
    price: float = Field(description="Price of item")


def test_get_ollama_host_bare_metal():
    with patch.dict(os.environ, {"OLLAMA_HOST": "http://127.0.0.1:11434", "CP_SERVICE": ""}):
        assert get_ollama_host() == "http://127.0.0.1:11434"


def test_get_ollama_host_docker_remap():
    # Inside docker container (CP_SERVICE set), localhost or 127.0.0.1 should remap to host.docker.internal
    with patch.dict(os.environ, {"OLLAMA_HOST": "http://localhost:11434", "CP_SERVICE": "copilot"}):
        assert get_ollama_host() == "http://host.docker.internal:11434"

    with patch.dict(os.environ, {"OLLAMA_HOST": "http://127.0.0.1:11434", "CP_SERVICE": "copilot"}):
        assert get_ollama_host() == "http://host.docker.internal:11434"


def test_resolve_ollama_model_tag_matching():
    # If Ollama has qwen3.5:9b, requesting 'qwen' or 'qwen3.5' resolves to the installed tag
    host = get_ollama_host()
    resolved = resolve_ollama_model(host, "qwen")
    assert "qwen" in resolved.lower()


def test_resolve_ollama_model_with_mocked_tags():
    host = "http://127.0.0.1:11434"
    mock_tags = {"models": [{"name": "gemma3:4b"}, {"name": "qwen2.5:7b"}, {"name": "llama3.2:latest"}]}
    with patch("httpx.Client.get") as mock_get:
        mock_get.return_value = MagicMock(status_code=200, json=lambda: mock_tags)
        assert resolve_ollama_model(host, "gemma3") == "gemma3:4b"
        assert resolve_ollama_model(host, "qwen") == "qwen2.5:7b"
        assert resolve_ollama_model(host, "llama3.2") == "llama3.2:latest"
        assert resolve_ollama_model(host, "unknown") == "qwen2.5:7b"  # prioritizes qwen


def test_multi_provider_resolution():
    with patch.dict(os.environ, {"LLM_PROVIDER": "qwen", "OPENAI_API_KEY": "sk-test", "GEMINI_API_KEY": "gem-test"}):
        with patch("cartpilot_common.engine.llm.is_qwen_available", return_value=True):
            with patch("cartpilot_common.engine.llm.is_openai_available", return_value=True):
                with patch("cartpilot_common.engine.llm.is_gemini_available", return_value=True):
                    order = _resolve_provider_order()
                    assert order[0] == PROVIDER_QWEN
                    assert PROVIDER_OPENAI in order
                    assert PROVIDER_GEMINI in order
                    assert get_active_provider() == PROVIDER_QWEN

    with patch.dict(os.environ, {"LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-test"}):
        with patch("cartpilot_common.engine.llm.is_openai_available", return_value=True):
            with patch("cartpilot_common.engine.llm.is_qwen_available", return_value=False):
                order = _resolve_provider_order()
                assert order[0] == PROVIDER_OPENAI
                assert get_active_provider() == PROVIDER_OPENAI

    with patch.dict(os.environ, {"LLM_PROVIDER": "gemini", "GEMINI_API_KEY": "gem-test"}):
        with patch("cartpilot_common.engine.llm.is_gemini_available", return_value=True):
            with patch("cartpilot_common.engine.llm.is_qwen_available", return_value=False):
                order = _resolve_provider_order()
                assert order[0] == PROVIDER_GEMINI
                assert get_active_provider() == PROVIDER_GEMINI


def test_ollama_live_structured():
    if not is_ollama_available():
        pytest.skip("Ollama is not running locally.")

    result = _call_ollama_structured(
        prompt="List an item named 'Basmati Rice' priced at 120.50 rupees.",
        schema=ItemSchema,
        system_prompt="You return item details in valid JSON.",
        max_retries=1
    )
    assert isinstance(result, ItemSchema)
    assert "Basmati" in result.name or "Rice" in result.name or len(result.name) > 0
    assert result.price > 0


def test_ollama_live_text():
    if not is_ollama_available():
        pytest.skip("Ollama is not running locally.")

    text = _call_ollama_text(
        prompt="Reply with the single word 'CONFIRMED'.",
        system_prompt="Follow instructions precisely."
    )
    assert "CONFIRMED" in text.upper()


def test_generate_structured_with_ollama():
    if not is_ollama_available():
        pytest.skip("Ollama is not running locally.")

    with patch.dict(os.environ, {"LLM_PROVIDER": "ollama"}):
        res = generate_structured(
            prompt="Product 'Tata Salt' at 28.00 rupees",
            schema=ItemSchema,
            preferred_provider="ollama"
        )
        assert isinstance(res, ItemSchema)
        assert res.price > 0


def test_copilot_schema_generation_with_ollama():
    if not is_ollama_available():
        pytest.skip("Ollama is not running locally.")

    with patch.dict(os.environ, {"LLM_PROVIDER": "qwen", "QWEN_MODEL": "qwen3.5:9b"}):
        prompt = "Owner asked: 'kitna becha aaj?'. Calendar says current_date is 2026-10-28."
        out = generate_structured(
            prompt=prompt,
            schema=CopilotLLMOutput,
            system_prompt="You write PostgreSQL SELECT queries over copilot.* views for store analytics.",
            preferred_provider="ollama"
        )
        assert isinstance(out, CopilotLLMOutput)
        assert out.plan is not None and len(out.plan) > 0
        assert out.sql is not None and "SELECT" in out.sql.upper()


def test_agentic_intent_and_schema_tool():
    from services.copilot.app.service import Step1IntentOrSchema, tool_get_exact_schema

    # 1. Test Schema Tool output
    schema_doc = tool_get_exact_schema(["copilot.online_orders"], role="owner", staff_can_see_money=True)
    assert "copilot.online_orders" in schema_doc
    assert "order_code" in schema_doc
    assert "order_total_rupees" in schema_doc

    # 2. Test Step 1 structured schema definitions
    greeting = Step1IntentOrSchema(is_generic=True, chat_reply="Hello! How can I help you?", needed_views=[])
    assert greeting.is_generic is True
    assert greeting.chat_reply is not None
    assert len(greeting.needed_views) == 0

    data_query = Step1IntentOrSchema(is_generic=False, chat_reply=None, needed_views=["copilot.daily_sales"])
    assert data_query.is_generic is False
    assert "copilot.daily_sales" in data_query.needed_views


