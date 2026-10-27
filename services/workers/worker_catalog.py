"""
Worker Entrypoint: Catalog Event Consumer (Spec 17 §4.5, Track C2)
"""

from services.workers.catalog_consumer import run_catalog_consumer_loop

if __name__ == "__main__":
    run_catalog_consumer_loop()
