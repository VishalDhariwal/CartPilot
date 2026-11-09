"""
Worker entrypoint alias for CP_SERVICE=worker-market.
"""
from services.workers.market_indexer import run_market_indexer_loop

if __name__ == "__main__":
    run_market_indexer_loop()
