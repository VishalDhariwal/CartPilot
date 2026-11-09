"""
Worker entrypoint alias for CP_SERVICE=worker-notifier.
"""
from services.workers.notifier import run_notifier_loop

if __name__ == "__main__":
    run_notifier_loop()
