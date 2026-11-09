"""
Worker entrypoint alias for CP_SERVICE=worker.
"""
from services.workers.main import main

if __name__ == "__main__":
    main()
