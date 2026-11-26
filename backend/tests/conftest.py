from pathlib import Path

import pytest
from pydantic import SecretStr

from mathlogs.settings import Settings, load_settings


@pytest.fixture
def unit_settings(tmp_path: Path) -> Settings:
    socket = tmp_path.resolve() / "socket"
    socket.mkdir(mode=0o700)
    return Settings(
        environment="test",
        db_socket=socket,
        db_port=55463,
        db_isolation_id=SecretStr("12345678-1234-4234-8234-123456789abc"),
    )


@pytest.fixture
def pg_settings(monkeypatch: pytest.MonkeyPatch) -> Settings:
    import os

    if not os.getenv("MATHLOGS_DB_ISOLATION_ID"):
        pytest.skip("Start the explicit M1 PostgreSQL fixture for integration tests")
    if os.getenv("MATHLOGS_ENVIRONMENT") != "test":
        pytest.fail("PostgreSQL tests require MATHLOGS_ENVIRONMENT=test")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    return load_settings()
