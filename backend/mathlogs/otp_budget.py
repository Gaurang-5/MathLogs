"""Disconnected OTP throttle candidate for a disposable PostgreSQL auth fixture."""

import asyncio
import hmac
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from ipaddress import IPv6Address, ip_address
from typing import Literal, Protocol

import psycopg
from sqlalchemy.exc import SQLAlchemyError

from .auth import AuthError, execute, first
from .database import DatabaseUnavailable, Sessions
from .identity import BAD_PROOF

OtpAction = Literal["send", "verify"]
OtpPurpose = Literal["staff_login", "student_login", "signup_otp"]
DATABASE_ERRORS = (DatabaseUnavailable, SQLAlchemyError, psycopg.Error, TimeoutError, ValueError)

RESERVE_SQL = """
WITH limits AS (
    SELECT * FROM unnest(CAST(:buckets AS bytea[]), CAST(:caps AS integer[])) AS limit_row(bucket, cap)
),
full_bucket AS (
    SELECT 1 FROM limits
    WHERE (
        SELECT count(*) FROM mathlogs_auth_fixture.otp_reservation AS reservation
        WHERE reservation.bucket = limits.bucket
          AND reservation.admitted_at > statement_timestamp() - interval '5 minutes'
    ) >= limits.cap
),
inserted AS (
    INSERT INTO mathlogs_auth_fixture.otp_reservation (bucket)
    SELECT limits.bucket FROM limits
    WHERE NOT EXISTS (SELECT 1 FROM full_bucket)
    RETURNING bucket
)
SELECT count(*) AS reserved FROM inserted
"""

CLEANUP_SQL = "SELECT mathlogs_auth_fixture.prune_otp_reservations(:batch_size) AS removed"


@dataclass(frozen=True)
class OtpAccount:
    kind: Literal["staff", "learner"]
    institute_id: str | None
    account_id: str


@dataclass(frozen=True)
class OtpIdentity:
    eligible: bool
    # A shared or unresolved guardian contact carries no account before selection.
    account: OtpAccount | None = None


@dataclass(frozen=True)
class Budget:
    bucket: bytes
    cap: int


class BudgetStore(Protocol):
    async def reserve(self, budgets: tuple[Budget, ...]) -> bool:
        """Return a decision only after the reservation transaction commits."""
        ...


class PostgresOtpStore:
    def __init__(self, sessions: Sessions) -> None:
        self._sessions = sessions

    async def reserve(self, budgets: tuple[Budget, ...]) -> bool:
        # Sort the actual lock identifiers, including any digest-prefix collisions.
        lock_ids = sorted({int.from_bytes(b.bucket[:8], "big", signed=True) for b in budgets})
        async with asyncio.timeout(2), self._sessions.transaction() as db:
            await execute(db, "SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
            await execute(db, "SET LOCAL lock_timeout = '500ms'")
            await execute(db, "SET LOCAL statement_timeout = '750ms'")
            await execute(db, "SET LOCAL synchronous_commit = on")
            for key in lock_ids:
                await execute(db, "SELECT pg_advisory_xact_lock(CAST(:key AS bigint))", key=key)
            # A separate statement takes its snapshot and timestamp after the locks are acquired.
            result = await first(
                db,
                RESERVE_SQL,
                buckets=[b.bucket for b in budgets],
                caps=[b.cap for b in budgets],
            )
            reserved = None if result is None else result["reserved"]
            if type(reserved) is not int or reserved not in {0, len(budgets)}:
                raise DatabaseUnavailable("Unexpected OTP reservation result")
            admitted = reserved != 0
        return admitted

    async def cleanup(self, batch_size: int = 256) -> int:
        """Delete a bounded batch regardless of current traffic or admission outcomes."""
        if not 1 <= batch_size <= 1024:
            raise ValueError("OTP cleanup batch size must be between 1 and 1024")
        async with asyncio.timeout(2), self._sessions.transaction() as db:
            await execute(db, "SET LOCAL statement_timeout = '750ms'")
            result = await first(db, CLEANUP_SQL, batch_size=batch_size)
            if result is None or type(result["removed"]) is not int:
                raise DatabaseUnavailable("Unexpected OTP cleanup result")
            removed: int = result["removed"]
        return removed


IdentityLookup = Callable[[], Awaitable[OtpIdentity]]


class OtpThrottle:
    def __init__(self, store: BudgetStore, budget_key: bytes) -> None:
        # The future fixture adapter must supply a dedicated secret, separate from signing.
        if len(budget_key) < 32:
            raise ValueError("An independent OTP budget key needs at least 32 bytes")
        self._store = store
        self._key = budget_key

    def _budget(self, action: OtpAction, cap: int, *scope: str | None) -> Budget:
        message = json.dumps(
            ("mathlogs:otp-budget:v2", action, *scope), ensure_ascii=True, separators=(",", ":")
        )
        return Budget(hmac.digest(self._key, message.encode(), "sha256"), cap)

    async def _admit(
        self,
        action: OtpAction,
        purpose: OtpPurpose,
        destination: str,
        socket_peer: str,
        resolve_identity: IdentityLookup,
    ) -> bool:
        # The adapter must pass a normalized destination and the trusted direct peer.
        try:
            source = ip_address(socket_peer)
        except ValueError:
            raise AuthError(503, "Verification service unavailable") from None
        if isinstance(source, IPv6Address):
            source = source.ipv4_mapped or source
        send = action == "send"
        try:
            if not await self._store.reserve(
                (self._budget(action, 500 if send else 1500, "source", str(source)),)
            ):
                raise AuthError(429, "Too many requests")

            # Source reservations survive a later unknown identity, denial or failure.
            identity = await resolve_identity()
            account = identity.account if identity.eligible else None
            account_scope = (
                ("account", account.kind, account.institute_id, account.account_id)
                if account is not None
                else ("shadow-account", destination)
            )
            allowed = await self._store.reserve(
                (
                    self._budget(action, 5 if send else 10, "destination", destination),
                    self._budget(action, 3 if send else 6, "purpose", purpose, destination),
                    self._budget(action, 3 if send else 6, *account_scope),
                )
            )
        except DATABASE_ERRORS:
            raise AuthError(503, "Verification service unavailable") from None
        return allowed and identity.eligible

    async def send(
        self,
        purpose: OtpPurpose,
        destination: str,
        socket_peer: str,
        resolve_identity: IdentityLookup,
        issue: Callable[[], Awaitable[None]],
    ) -> None:
        """Emit no identity result. The caller uses one generic send response."""
        if await self._admit("send", purpose, destination, socket_peer, resolve_identity):
            await issue()

    async def verify[T](
        self,
        purpose: OtpPurpose,
        destination: str,
        socket_peer: str,
        resolve_identity: IdentityLookup,
        consume: Callable[[], Awaitable[T]],
    ) -> T:
        """Admit before the existing atomic OTP-consumption and credential transaction."""
        if not await self._admit("verify", purpose, destination, socket_peer, resolve_identity):
            raise AuthError(400, BAD_PROOF)
        return await consume()
