"""
OpenTelemetry Tracing Engine (Spec 16 §8).
Configured by OTEL_EXPORTER_OTLP_ENDPOINT; acts as a graceful no-op when unset.
"""

from contextlib import contextmanager
import logging
import os
from typing import Generator, Optional

logger = logging.getLogger("cartpilot.tracing")

_IS_INITIALIZED = False


def init_tracing(service_name: str) -> None:
    """Initializes OpenTelemetry TracerProvider if OTEL_EXPORTER_OTLP_ENDPOINT is configured."""
    global _IS_INITIALIZED
    if _IS_INITIALIZED:
        return

    endpoint = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT")
    if not endpoint:
        # No-op mode
        return

    try:
        from opentelemetry import trace
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor
        from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
        from opentelemetry.sdk.resources import Resource

        resource = Resource.create({"service.name": service_name})
        provider = TracerProvider(resource=resource)
        processor = BatchSpanProcessor(OTLPSpanExporter(endpoint=endpoint, insecure=True))
        provider.add_span_processor(processor)
        trace.set_tracer_provider(provider)
        _IS_INITIALIZED = True
        logger.info(f"OpenTelemetry tracing initialized for service '{service_name}' pointing to {endpoint}")
    except Exception as e:
        logger.warning(f"Could not initialize OpenTelemetry: {e}. Running in tracing no-op mode.")


@contextmanager
def trace_span(name: str, attributes: Optional[dict] = None) -> Generator[None, None, None]:
    """Lightweight context manager for tracing spans. No-op if OTel is disabled."""
    endpoint = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT")
    if not endpoint or not _IS_INITIALIZED:
        yield
        return

    try:
        from opentelemetry import trace
        tracer = trace.get_tracer("cartpilot")
        with tracer.start_as_current_span(name, attributes=attributes or {}):
            yield
    except Exception:
        yield
