import os
import pytest
from dotenv import load_dotenv

load_dotenv()


@pytest.fixture(scope="session")
def test_db_url():
    """
    Retrieves TEST_DATABASE_URL. Skips platform test suite if not set.
    """
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("TEST_DATABASE_URL environment variable is not configured. Skipping platform tests.")
    return url


@pytest.fixture(scope="session", autouse=True)
def run_platform_migrations(test_db_url):
    """
    Applies migrations to the test database once per test session.
    """
    from ops.migrate import run_migrations
    run_migrations(test_db_url)
