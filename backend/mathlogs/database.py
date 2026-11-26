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

from .settings import DATABASE, READER, Settings, verify_socket_directory

IDENTITY_SQL = """
SELECT current_database(), current_user, inet_server_addr() IS NULL,
       current_setting('mathlogs.m1_isolation_id', true),
       current_setting('transaction_read_only')
"""


class DatabaseUnavailable(RuntimeError):
    pass


class Database:
    def __init__(self, settings: Settings) -> None:
        async def connect() -> psycopg.AsyncConnection[tuple[object, ...]]:
            verify_socket_directory(settings.db_socket)
            connection = await psycopg.AsyncConnection.connect(
                host=str(settings.db_socket),
                port=settings.db_port,
                dbname=DATABASE,
                user=READER,
                passfile=str(settings.db_socket / "m1-unused-passfile"),
                sslmode="disable",
                connect_timeout=settings.db_connect_seconds,
                client_encoding="UTF8",
                options=(
                    "-c default_transaction_read_only=on -c timezone=UTC "
                    f"-c statement_timeout={settings.statement_timeout_ms}"
                ),
            )
            try:
                async with connection.cursor() as cursor:
                    await cursor.execute(IDENTITY_SQL)
                    identity = await cursor.fetchone()
                if identity != (
                    DATABASE,
                    READER,
                    True,
                    settings.db_isolation_id.get_secret_value(),
                    "on",
                ):
                    raise DatabaseUnavailable("Isolated database identity check failed")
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
