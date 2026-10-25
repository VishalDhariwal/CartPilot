"""
Worker entrypoint alias for CP_SERVICE=worker-dispatcher.
"""
from services.workers.dispatcher import run_dispatcher_loop

if __name__ == "__main__":
    run_dispatcher_loop()
