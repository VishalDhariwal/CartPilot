"""
Worker entrypoint alias for CP_SERVICE=worker-core.
"""
from services.workers.core_worker import run_core_worker_loop

if __name__ == "__main__":
    run_core_worker_loop()
