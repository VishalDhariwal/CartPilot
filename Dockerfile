FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    HF_HOME=/app/cache/huggingface

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    postgresql-client \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu && \
    pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt && \
    pip install --no-cache-dir bcrypt redis sqlglot

COPY packages/ ./packages/
COPY services/ ./services/
COPY backend/ ./backend/
COPY ops/ ./ops/
COPY seed_catalog.json .
COPY docs/ ./docs/
COPY entrypoint.py .

RUN pip install --no-cache-dir -e ./packages/cartpilot_common

COPY cartpilot-merchant/dist ./cartpilot-merchant/dist

EXPOSE 8000 8001 8002 8003 8004 8005 8006 8007 8008 8009

HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:${PORT:-8000}/healthz || exit 1

ENTRYPOINT ["python3", "entrypoint.py"]
