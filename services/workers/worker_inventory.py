"""
Worker entrypoint alias for CP_SERVICE=worker-inventory.
"""
from services.workers.inventory_consumer import run_inventory_consumer_loop

if __name__ == "__main__":
    run_inventory_consumer_loop()
