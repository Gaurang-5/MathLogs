import asyncio
import logging
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from mathlogs.contracts import WireModel, iso_milliseconds, json_number
from mathlogs.database import Database
from mathlogs.main import create_app, database_for
from mathlogs.settings import ConfigurationError, Settings, load_settings


def adjusted(settings: Settings, **changes: object) -> Settings:
    return Settings.model_validate(settings.model_dump() | changes)


def transport(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture")


def test_settings_fail_closed(unit_settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    names = ("ENVIRONMENT", "DB_SOCKET", "DB_PORT", "DB_ISOLATION_ID")
    for name in names:
        monkeypatch.delenv("MATHLOGS_" + name, raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://sensitive@production.invalid/production")
    with pytest.raises(ConfigurationError, match="Invalid or missing"):
        load_settings()
    invalid_changes: list[dict[str, object]] = [
        {"environment": "production"},
        {"environment": "staging"},
        {"environment": "staging", "staging_authorized": True, "docs_enabled": True},
        {"db_socket": "production.invalid"},
        {"db_socket": "/tmp"},
        {"cors_origins": ["*"]},
        {"cors_origins": ["https://user:secret@site.invalid"]},
        {"db_isolation_id": "private-secret-not-a-marker"},
        {"pool_size": 75},
    ]
    for change in invalid_changes:
        with pytest.raises(ValidationError) as raised:
            adjusted(unit_settings, **change)
        assert "private-secret-not-a-marker" not in str(raised.value)
    assert (
        adjusted(unit_settings, environment="staging", staging_authorized=True).environment
        == "staging"
    )
    monkeypatch.setenv("PGHOSTADDR", "192.0.2.1")
    with pytest.raises(ValidationError, match="overrides are disabled"):
        adjusted(unit_settings)


def test_endpoint_scope_lifecycle_and_clean_headers(
    unit_settings: Settings, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    closed = []
    app = create_app(unit_settings)

    async def close(database: Database) -> None:
        closed.append(database)

    monkeypatch.setattr(Database, "close", close)

    async def scenario() -> None:
        assert not hasattr(app.state, "database")
        async with app.router.lifespan_context(app), transport(app) as client:
            assert isinstance(app.state.database, Database)
            request_id = "12345678-1234-4234-8234-123456789abc"
            live = await client.get("/livez", headers={"X-Correlation-Id": request_id})
            assert live.json() == {"status": "ok"}
            assert live.headers["cache-control"] == "no-store"
            assert live.headers["x-correlation-id"] == request_id
            version = await client.get("/version")
            assert version.json() == {"version": "0.1.0"}
            ready = await client.get("/readyz")
            assert ready.status_code == 503
            assert ready.json()["code"] == "DATABASE_UNAVAILABLE"
            for missing in ("/docs", "/openapi.json", "/api/students", "/api/auth/refresh"):
                assert (await client.get(missing)).status_code == 404
            denied = await client.post("/livez")
            assert denied.status_code == 405
            assert denied.headers["allow"] == "GET"
            injected = await client.get(
                "/livez?cookie-secret=2",
                headers={
                    "X-Correlation-Id": "secret-user-marker",
                    "Authorization": "Bearer private-token",
                },
            )
            assert injected.headers["x-correlation-id"] != "secret-user-marker"
        assert not hasattr(app.state, "database")

    with caplog.at_level(logging.INFO, logger="mathlogs.http"):
        asyncio.run(scenario())
    assert len(closed) == 1
    assert "database" not in caplog.text.lower()
    for private in (
        "private-token",
        "cookie-secret",
        "secret-user-marker",
        str(unit_settings.db_socket),
    ):
        assert private not in caplog.text


def test_error_boundaries_limits_and_cors(
    unit_settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    app = create_app(
        adjusted(
            unit_settings,
            cors_origins=["http://localhost:5173"],
            docs_enabled=True,
            request_timeout_seconds=0.025,
            max_request_bytes=6,
        )
    )

    @app.get("/raise")
    async def explode() -> None:
        raise RuntimeError("raw-secret-error")

    @app.get("/wait")
    async def wait() -> None:
        await asyncio.sleep(1)

    @app.get("/input")
    async def validate(value: int) -> int:
        return value

    async def chunks() -> AsyncIterator[bytes]:
        yield b"secret"
        yield b"data"

    async def good_chunks() -> AsyncIterator[bytes]:
        yield b"good"
        yield b"ok"

    async def scenario() -> None:
        async with app.router.lifespan_context(app), transport(app) as client:
            assert (await client.get("/openapi.json")).status_code == 200
            too_large = await client.request("GET", "/livez", content=chunks())
            assert too_large.status_code == 413
            assert (await client.request("GET", "/livez", content=good_chunks())).status_code == 200
            failed = await client.get("/raise")
            assert failed.json()["code"] == "INTERNAL_ERROR"
            assert "raw-secret-error" not in failed.text
            invalid = await client.get("/input?value=pii-secret")
            assert invalid.status_code == 422 and "pii-secret" not in invalid.text
            assert (await client.get("/wait")).status_code == 504
            ok = await client.options(
                "/livez",
                headers={
                    "Origin": "http://localhost:5173",
                    "Access-Control-Request-Method": "GET",
                },
            )
            assert ok.headers["access-control-allow-origin"] == "http://localhost:5173"
            assert ok.headers["x-correlation-id"]
            bad = await client.options(
                "/livez",
                headers={
                    "Origin": "https://elsewhere.invalid",
                    "Access-Control-Request-Method": "GET",
                },
            )
            assert "access-control-allow-origin" not in bad.headers

    with caplog.at_level(logging.INFO, logger="mathlogs.http"):
        asyncio.run(scenario())
    assert "raw-secret-error" not in caplog.text and "pii-secret" not in caplog.text


def test_readiness_dependency_can_be_injected(unit_settings: Settings) -> None:
    app = create_app(unit_settings)

    class Available:
        async def check(self) -> bool:
            return True

    app.dependency_overrides[database_for] = Available

    async def scenario() -> None:
        async with app.router.lifespan_context(app), transport(app) as client:
            assert (await client.get("/readyz")).json() == {
                "status": "ready",
                "database": "reachable",
            }

    asyncio.run(scenario())


def test_contract_shapes() -> None:
    class Page(WireModel):
        next_cursor: str | None = None
        total_count: int

    page = Page.model_validate({"total_count": 2})
    explicit = Page.model_validate({"total_count": 2, "next_cursor": None})
    assert page.model_dump(exclude_unset=True) == {"totalCount": 2}
    assert explicit.model_dump(exclude_unset=True) == {"nextCursor": None, "totalCount": 2}
    assert iso_milliseconds(datetime(2026, 1, 1, microsecond=123999)) == "2026-01-01T00:00:00.123Z"
    assert iso_milliseconds(
        datetime(2026, 1, 1, 5, 30, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    ) == iso_milliseconds(datetime(2026, 1, 1, tzinfo=UTC))
    assert json_number(Decimal("12.34")) == 12.34
    assert json_number(Decimal("4500")) == 4500
    for unsafe in ("NaN", "Infinity", "9007199254740993", "1.123456789123456789"):
        with pytest.raises(ValueError):
            json_number(Decimal(unsafe))
