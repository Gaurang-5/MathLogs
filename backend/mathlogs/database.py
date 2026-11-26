from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import psycopg
from sqlalchemy import URL, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from .settings import AUTH_WRITER, DATABASE, READER, Settings, verify_socket_directory

IDENTITY_SQL = """
SELECT current_database(), current_user, inet_server_addr() IS NULL,
       current_setting('mathlogs.m1_isolation_id', true),
       current_setting('transaction_read_only')
"""


class DatabaseUnavailable(RuntimeError):
    pass


class Database:
    def __init__(self, settings: Settings, *, auth_writer: bool = False) -> None:
        if auth_writer and not settings.auth_enabled:
            raise DatabaseUnavailable("Local auth writer is disabled")
        role = AUTH_WRITER if auth_writer else READER
        read_only = "off" if auth_writer else "on"

        async def connect() -> psycopg.AsyncConnection[tuple[object, ...]]:
            verify_socket_directory(settings.db_socket)
            connection = await psycopg.AsyncConnection.connect(
                host=str(settings.db_socket),
                port=settings.db_port,
                dbname=DATABASE,
                user=role,
                passfile=str(settings.db_socket / "m1-unused-passfile"),
                sslmode="disable",
                connect_timeout=settings.db_connect_seconds,
                client_encoding="UTF8",
                options=(
                    f"-c default_transaction_read_only={read_only} -c timezone=UTC "
                    f"-c statement_timeout={settings.statement_timeout_ms}"
                ),
            )
            try:
                async with connection.cursor() as cursor:
                    await cursor.execute(IDENTITY_SQL)
                    identity = await cursor.fetchone()
                if identity != (
                    DATABASE,
                    role,
                    True,
                    settings.db_isolation_id.get_secret_value(),
                    read_only,
                ):
                    raise DatabaseUnavailable("Isolated database identity check failed")
                if auth_writer:
                    async with connection.cursor() as cursor:
                        await cursor.execute(
                            "SELECT current_setting('mathlogs.m2_auth_isolation_id', true),"
                            " NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)"
                            " FROM pg_roles WHERE rolname = current_user"
                        )
                        if await cursor.fetchone() != (
                            settings.db_isolation_id.get_secret_value(),
                            True,
                        ):
                            raise DatabaseUnavailable("Expected the disposable auth fixture")
                await connection.rollback()
            except BaseException:
                await connection.close()
                raise
            return connection

        self.engine = create_async_engine(
            URL.create("postgresql+psycopg"),
            async_creator=connect,
            pool_size=settings.pool_size,
            max_overflow=settings.pool_overflow,
            pool_timeout=settings.pool_timeout_seconds,
            pool_pre_ping=True,
            hide_parameters=True,
        )
        self.sessions = Sessions(self.engine)

    async def check(self) -> bool:
        try:
            async with self.sessions.session() as session:
                return bool(await session.scalar(text("SELECT 1")) == 1)
        except (SQLAlchemyError, psycopg.Error, DatabaseUnavailable, ValueError):
            return False

    async def close(self) -> None:
        await self.engine.dispose()


class Sessions:
    def __init__(self, engine: AsyncEngine) -> None:
        self._sessions = async_sessionmaker(engine, autoflush=False, expire_on_commit=False)

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        async with self._sessions() as session:
            yield session

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[AsyncSession]:
        async with self._sessions.begin() as session:
            yield session
