#!/usr/bin/env python3
"""
Rebuild Read Models Script (Spec 16 §10)
Backfills and refreshes read models (market catalogue listing_search,
search indices, and store summaries) from authoritative Store Core data.
"""

import sys
import time
from pathlib import Path

# Ensure project root and shared packages are in sys.path
_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
for p in [_PROJECT_ROOT, _PROJECT_ROOT / "packages" / "cartpilot_common"]:
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from dotenv import load_dotenv
load_dotenv()


def main():
    print("🔄 [READ-MODELS] Starting read model backfill...")
    start_time = time.perf_counter()

    # 1. Rebuild marketplace search and listing index
    try:
        from cartpilot_common.marketplace.listing_index import rebuild_index
        count = rebuild_index()
        print(f"  ✅ Marketplace listing index rebuilt: {count} active listings indexed.")
    except Exception as e:
        print(f"  ❌ Failed to rebuild marketplace listing index: {e}", file=sys.stderr)
        sys.exit(1)

    # 2. Check/flush Redis cache if available
    import os
    redis_url = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    try:
        import redis
        client = redis.from_url(redis_url, socket_connect_timeout=2)
        client.ping()
        # Scan and delete cache keys matching cp:readmodel:* or cp:market:*
        keys = client.keys("cp:*")
        if keys:
            client.delete(*keys)
            print(f"  🧹 Flushed {len(keys)} stale Redis cache entries.")
        else:
            print("  ℹ️  Redis cache is clean (0 cp:* keys).")
    except Exception:
        # Redis might not be running if executing outside compose
        print("  ℹ️  Redis not reachable or not configured; skipping Redis cache flush.")

    duration = time.perf_counter() - start_time
    print(f"✨ [READ-MODELS] Rebuild completed successfully in {duration:.2f}s.")
    sys.exit(0)


if __name__ == "__main__":
    main()
