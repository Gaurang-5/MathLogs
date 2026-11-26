import asyncio
from datetime import datetime
from decimal import Decimal
from uuid import uuid4

import httpx
import psycopg
import pytest
from pydantic import SecretStr
from sqlalchemy import URL, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError, InvalidRequestError
from sqlalchemy.ext.asyncio import create_async_engine

from mathlogs.database import IDENTITY_SQL, Database, Sessions
from mathlogs.main import create_app
from mathlogs.models import Admin, AdminSession, CoachingFeeMode, Institute, RefreshToken, Tier
from mathlogs.settings import DATABASE, Settings, verify_socket_directory
from scripts.schema_check import describe

pytestmark = pytest.mark.postgres


def test_model_schema_parity(pg_settings: Settings) -> None:
    async def scenario() -> None:
        database = Database(pg_settings)
        try:
            async with database.engine.connect() as connection:
                report = await connection.run_sync(describe)
                assert report["mappedTables"] == [
                    "Admin",
                    "AdminSession",
                    "Institute",
                    "RefreshToken",
                ]
                assert report["relations"] >= 84
        finally:
            await database.close()

    asyncio.run(scenario())


def test_postgres_pool_isolation_and_cleanup(pg_settings: Settings) -> None:
    async def scenario() -> None:
        settings = Settings.model_validate(pg_settings.model_dump() | {"pool_size": 2})
        database = Database(settings)
        try:
            async with database.sessions.session() as session:
                first = await session.scalar(text("SELECT pg_backend_pid()"))
            async with database.sessions.session() as session:
                assert await session.scalar(text("SELECT pg_backend_pid()")) == first
            async with (
                database.sessions.transaction() as one,
                database.sessions.transaction() as two,
            ):
                pid_one, pid_two = await asyncio.gather(
                    one.scalar(text("SELECT pg_backend_pid()")),
                    two.scalar(text("SELECT pg_backend_pid()")),
                )
                assert pid_one != pid_two
                assert (
                    await one.scalar(text("SHOW statement_timeout"))
                    == f"{settings.statement_timeout_ms}ms"
                )
                assert await one.scalar(text("SHOW transaction_read_only")) == "on"
            with pytest.raises(DBAPIError):
                async with database.sessions.transaction() as session:
                    await session.execute(text("SELECT 1 / 0"))
            assert await database.check()
            assert "Current Checked out connections: 0" in database.engine.pool.status()
        finally:
            await database.close()

    asyncio.run(scenario())


def test_pg_identity_and_readiness(pg_settings: Settings) -> None:
    async def check(settings: Settings, expected: int) -> None:
        app = create_app(settings)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://fixture"
            ) as client,
        ):
            assert (await client.get("/livez")).status_code == 200
            ready = await client.get("/readyz")
            assert ready.status_code == expected
            assert settings.db_isolation_id.get_secret_value() not in ready.text

    asyncio.run(check(pg_settings, 200))
    wrong = Settings.model_validate(
        pg_settings.model_dump() | {"db_isolation_id": SecretStr(str(uuid4()))}
    )
    asyncio.run(check(wrong, 503))


def test_transactions_and_db_contract_on_fixture_only(pg_settings: Settings) -> None:
    async def scenario() -> None:
        verify_socket_directory(pg_settings.db_socket)
        reader = Database(pg_settings)

        async def writer_connection() -> psycopg.AsyncConnection[tuple[object, ...]]:
            connection = await psycopg.AsyncConnection.connect(
                host=str(pg_settings.db_socket),
                port=pg_settings.db_port,
                dbname=DATABASE,
                user="mathlogs_m1_owner",
                sslmode="disable",
                options="-c timezone=UTC -c statement_timeout=2000",
            )
            try:
                async with connection.cursor() as cursor:
                    await cursor.execute(IDENTITY_SQL)
                    assert await cursor.fetchone() == (
                        DATABASE,
                        "mathlogs_m1_owner",
                        True,
                        pg_settings.db_isolation_id.get_secret_value(),
                        "off",
                    )
                await connection.rollback()
            except BaseException:
                await connection.close()
                raise
            return connection

        assert await reader.check()
        engine = create_async_engine(
            URL.create("postgresql+psycopg"), async_creator=writer_connection
        )
        writer = Sessions(engine)
        entry = str(uuid4())
        at = datetime(2025, 9, 18, 8, 4, 3, 123000)
        try:
            async with writer.transaction() as session:
                session.add(Institute(id=entry, name="Synthetic M1", updated_at=at))
                await session.flush()
                session.add(
                    Admin(id=entry, username=entry, password="synthetic", institute_id=entry)
                )
                await session.flush()
                session.add(AdminSession(id=entry, admin_id=entry, expires_at=at))
                session.add(RefreshToken(id=entry, token=entry, admin_id=entry, expires_at=at))
            async with reader.sessions.session() as session:
                institute = await session.get_one(Institute, entry)
                assert institute.plan is Tier.MARKETPLACE
                assert institute.coaching_fee_mode is CoachingFeeMode.CURRENT_DUE_BASED
                assert institute.created_at.tzinfo is None and institute.updated_at == at
                assert institute.slug is None and institute.status == "ACTIVE"
                token = await session.get_one(RefreshToken, entry)
                assert token.session_id is None and token.expires_at == at
                admin = await session.get_one(Admin, entry)
                assert admin.password_version == 1 and admin.role == "INSTITUTE_ADMIN"
                with pytest.raises(InvalidRequestError):
                    _ = admin.password
            for forbidden in (
                'SELECT password FROM "Admin"',
                'SELECT token FROM "RefreshToken"',
                'SELECT * FROM "FeeRecord"',
            ):
                with pytest.raises(DBAPIError):
                    async with reader.sessions.session() as session:
                        await session.execute(text(forbidden))
            with pytest.raises(DBAPIError):
                async with reader.sessions.transaction() as session:
                    await session.execute(
                        text('UPDATE "Admin" SET username = :name WHERE id = :id'),
                        {"name": "denied", "id": entry},
                    )

            with pytest.raises(IntegrityError, match="Admin_instituteId_fkey"):
                async with writer.transaction() as session:
                    session.add(
                        Admin(
                            id=entry + "-fk",
                            username=entry + "-fk",
                            password="synthetic",
                            institute_id="missing",
                        )
                    )
            with pytest.raises(IntegrityError, match="Admin_username_key"):
                async with writer.transaction() as session:
                    session.add(Admin(id=entry + "-unique", username=entry, password="synthetic"))
            with pytest.raises(RuntimeError, match="rollback"):
                async with writer.transaction() as session:
                    session.add(
                        Admin(
                            id=entry + "-rollback",
                            username=entry + "-rollback",
                            password="synthetic",
                        )
                    )
                    await session.flush()
                    raise RuntimeError("rollback")
            async with writer.transaction() as session:
                assert (
                    await session.scalar(select(Admin.id).where(Admin.id == entry + "-rollback"))
                    is None
                )
                assert await session.scalar(
                    text("SELECT CAST(:amount AS numeric(14,4))"), {"amount": Decimal("21.1234")}
                ) == Decimal("21.1234")
                assert (
                    await session.scalar(
                        text(
                            "SELECT CAST('2025-09-18T13:34:03.123+05:30' AS timestamptz) AT TIME ZONE 'UTC'"
                        )
                    )
                    == at
                )
                assert (
                    await session.scalar(text("SELECT CAST(:paise AS integer)"), {"paise": 249_900})
                    == 249_900
                )
        finally:
            await engine.dispose()
            await reader.close()

    asyncio.run(scenario())
