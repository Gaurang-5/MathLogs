"""Test the disconnected candidate's control flow without running PostgreSQL."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import cast

import psycopg
import pytest
from sqlalchemy.exc import OperationalError

from mathlogs import otp_budget as candidate
from mathlogs.auth import AuthError
from mathlogs.database import DatabaseUnavailable, Sessions
from mathlogs.identity import BAD_PROOF
from mathlogs.otp_budget import OtpAccount, OtpIdentity, OtpThrottle, PostgresOtpStore

PEER = "192.0.2.9"
DESTINATION = "1234567890"
MAPPED_PEER = "::ffff:192.0.2.9"
SHARED = OtpIdentity(eligible=True)
UNKNOWN = OtpIdentity(eligible=False)
LEARNER = OtpIdentity(eligible=True, account=OtpAccount("learner", "tenant-a", "learner-a"))


class FixtureTransactions:
    """Serialize an in-memory ledger. This substitutes database behavior, including commit."""

    def __init__(self, patch: pytest.MonkeyPatch) -> None:
        self.now = 1000.0
        self.ledger: list[tuple[bytes, float]] = []
        self.events: list[str] = []
        self.batches: list[tuple[list[bytes], list[int]]] = []
        self.failure: tuple[int, str, Exception] | None = None
        self.transactions = 0
        self._mutex = asyncio.Lock()
        patch.setattr(candidate, "execute", self.execute)
        patch.setattr(candidate, "first", self.first)

    def fail(self, phase: str) -> None:
        if self.failure is not None:
            number, target_phase, error = self.failure
            if number == self.transactions and phase == target_phase:
                raise error

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator["FixtureTransactions"]:
        async with self._mutex:
            self.transactions += 1
            self.fail("checkout")
            snapshot = self.ledger.copy()
            self.events.append("begin")
            try:
                yield self
                self.fail("commit")
            except BaseException:
                self.ledger = snapshot
                self.events.append("rollback")
                raise
            self.events.append("commit")

    async def execute(self, db: "FixtureTransactions", query: str, **params: object) -> None:
        assert db is self
        self.fail("query")
        self.events.append(f"lock:{params['key']}" if "key" in params else query)

    async def first(
        self, db: "FixtureTransactions", query: str, **params: object
    ) -> dict[str, int]:
        assert db is self
        self.fail("query")
        if query == candidate.CLEANUP_SQL:
            size = cast(int, params["batch_size"])
            expired = [row for row in self.ledger if row[1] <= self.now - 360][:size]
            for row in expired:
                self.ledger.remove(row)
            return {"removed": len(expired)}
        assert query == candidate.RESERVE_SQL
        buckets = cast(list[bytes], params["buckets"])
        caps = cast(list[int], params["caps"])
        self.batches.append((buckets, caps))
        if any(
            sum(key == bucket and at > self.now - 300 for key, at in self.ledger) >= cap
            for bucket, cap in zip(buckets, caps, strict=True)
        ):
            return {"reserved": 0}
        self.ledger.extend((bucket, self.now) for bucket in buckets)
        return {"reserved": len(buckets)}

    def new_worker(self) -> OtpThrottle:
        return OtpThrottle(self.store(), b"fixture-only-budget-key".ljust(32, b"-"))

    def store(self) -> PostgresOtpStore:
        return PostgresOtpStore(cast(Sessions, self))


@pytest.fixture
def database(monkeypatch: pytest.MonkeyPatch) -> FixtureTransactions:
    return FixtureTransactions(monkeypatch)


async def identity(who: OtpIdentity = LEARNER) -> OtpIdentity:
    return who


def test_source_admission_is_exact_rolling_and_action_specific(
    database: FixtureTransactions,
) -> None:
    async def run() -> None:
        worker = database.new_worker()

        async def issue() -> None:
            assert database.events[-1] == "commit"

        await worker.send("student_login", DESTINATION, PEER, identity, issue)
        (source,), (cap,) = database.batches[0]
        assert cap == 500
        database.ledger.extend((source, database.now) for _ in range(499))
        database.now += 299.999

        async def unexpected_lookup() -> OtpIdentity:
            pytest.fail("Source denial must precede account lookup")

        with pytest.raises(AuthError) as denied:
            await worker.send("student_login", DESTINATION, MAPPED_PEER, unexpected_lookup, issue)
        assert denied.value.status == 429
        assert database.events[-1] == "commit"

        async def consume() -> str:
            assert database.events[-1] == "commit"
            return "synthetic-proof"

        assert await worker.verify("student_login", DESTINATION, PEER, identity, consume) == (
            "synthetic-proof"
        )
        (verify_source,), (verify_cap,) = database.batches[-2]
        assert verify_cap == 1500 and verify_source != source
        database.now = 1300
        await worker.send("student_login", DESTINATION, PEER, identity, issue)

    asyncio.run(run())


def test_concurrent_workers_commit_source_on_identity_denial(
    database: FixtureTransactions,
) -> None:
    async def run() -> None:
        workers = (database.new_worker(), database.new_worker())
        issued = 0

        async def issue() -> None:
            nonlocal issued
            assert database.events[-1] == "commit"
            issued += 1

        attempts = [
            workers[i % 2].send("student_login", DESTINATION, PEER, identity, issue)
            for i in range(8)
        ]
        assert await asyncio.gather(*attempts) == [None] * 8
        (source,), _ = database.batches[0]
        assert sum(bucket == source for bucket, _ in database.ledger) == 8
        assert issued == 3
        assert database.events.count("commit") == 16
        assert database.events.count("rollback") == 0

        replacement = database.new_worker()
        database.now = 1299.999
        await replacement.send("student_login", DESTINATION, PEER, identity, issue)
        assert issued == 3
        database.now = 1300
        await replacement.send("student_login", DESTINATION, PEER, identity, issue)
        assert issued == 4

    asyncio.run(run())


def test_stable_account_budget_across_contacts_and_separate_shadow_budget(
    database: FixtureTransactions,
) -> None:
    async def run() -> None:
        worker = database.new_worker()
        issued = 0

        async def issue() -> None:
            nonlocal issued
            issued += 1

        for destination in ("1234567891", "1234567892", "1234567893"):
            await worker.send("student_login", destination, PEER, identity, issue)
        known = [database.batches[i][0][2] for i in (1, 3, 5)]
        assert len(set(known)) == 1

        await worker.send("staff_login", DESTINATION, PEER, identity, issue)
        assert issued == 3

        await worker.send("student_login", DESTINATION, PEER, lambda: identity(UNKNOWN), issue)
        shadow = database.batches[-1][0][2]
        assert shadow not in known
        assert issued == 3

        await worker.send("student_login", DESTINATION, PEER, lambda: identity(SHARED), issue)
        assert database.batches[-1][0][2] == shadow
        assert issued == 4

        sibling = OtpIdentity(True, OtpAccount("learner", "tenant-a", "learner-b"))
        await worker.send("student_login", DESTINATION, PEER, lambda: identity(sibling), issue)
        assert database.batches[-1][0][2] not in {known[0], shadow}
        assert issued == 5
        assert all(len(bucket) == 32 for bucket, _ in database.ledger)

    asyncio.run(run())


def test_unknown_and_budget_denials_have_same_verification_error(
    database: FixtureTransactions,
) -> None:
    async def run() -> None:
        worker = database.new_worker()

        async def consume() -> str:
            return "synthetic-proof"

        for _ in range(6):
            assert await worker.verify("student_login", DESTINATION, PEER, identity, consume) == (
                "synthetic-proof"
            )

        async def unexpected_consume() -> str:
            pytest.fail("Denied verification must not consume a proof or issue a session")

        errors = []
        for lookup in (identity, lambda: identity(UNKNOWN)):
            with pytest.raises(AuthError) as denied:
                await worker.verify("student_login", DESTINATION, PEER, lookup, unexpected_consume)
            errors.append((denied.value.status, denied.value.message))
        assert errors == [(400, BAD_PROOF)] * 2

    asyncio.run(run())


def test_verification_destination_quota_combines_sources_and_purposes(
    database: FixtureTransactions,
) -> None:
    async def run() -> None:
        workers = [database.new_worker(), database.new_worker()]
        completed = 0

        async def consume() -> None:
            nonlocal completed
            completed += 1

        for _ in range(6):
            await workers[0].verify("student_login", DESTINATION, PEER, identity, consume)
        other_peer = "192.0.2.10"
        for _ in range(4):
            await workers[1].verify(
                "signup_otp", DESTINATION, other_peer, lambda: identity(SHARED), consume
            )
        with pytest.raises(AuthError) as denied:
            await workers[1].verify(
                "signup_otp", DESTINATION, other_peer, lambda: identity(SHARED), consume
            )
        assert (denied.value.status, denied.value.message) == (400, BAD_PROOF)
        assert completed == 10
        locks = sorted(
            {int.from_bytes(key[:8], "big", signed=True) for key in database.batches[-1][0]}
        )
        assert database.events[-len(locks) - 1 : -1] == [f"lock:{key}" for key in locks]
        assert database.events[-1] == "commit"

    asyncio.run(run())


@pytest.mark.parametrize("action", ["send", "verify"])
@pytest.mark.parametrize(
    ("transaction", "phase", "error"),
    [
        (1, "checkout", OperationalError(None, None, Exception("private error"))),
        (1, "query", ValueError("private socket rejected")),
        (1, "commit", DatabaseUnavailable("private marker")),
        (2, "checkout", OperationalError(None, None, Exception("private checkout"))),
        (2, "query", psycopg.OperationalError("private socket")),
        (2, "commit", TimeoutError("private details")),
    ],
)
def test_database_failure_never_calls_issuance_or_verification(
    database: FixtureTransactions,
    action: str,
    transaction: int,
    phase: str,
    error: Exception,
) -> None:
    async def run() -> None:
        worker = database.new_worker()
        database.failure = transaction, phase, error

        async def forbidden_effect() -> None:
            pytest.fail("Database failure must stop credential and delivery callbacks")

        with pytest.raises(AuthError) as unavailable:
            callback = worker.send if action == "send" else worker.verify
            await callback("student_login", DESTINATION, PEER, identity, forbidden_effect)
        assert unavailable.value.status == 503
        assert unavailable.value.message == "Verification service unavailable"
        assert len(database.ledger) == (0 if transaction == 1 else 1)

    asyncio.run(run())


def test_identity_lookup_failure_retains_source_reservation(
    database: FixtureTransactions,
) -> None:
    async def run() -> None:
        worker = database.new_worker()

        async def bad_lookup() -> OtpIdentity:
            assert database.events[-1] == "commit"
            raise psycopg.OperationalError("private error")

        async def unexpected() -> None:
            pytest.fail("A failed identity lookup must not issue a challenge")

        with pytest.raises(AuthError) as unavailable:
            await worker.send("student_login", DESTINATION, PEER, bad_lookup, unexpected)
        assert unavailable.value.status == 503
        assert len(database.ledger) == 1

    asyncio.run(run())


def test_cleanup_is_bounded_and_preserves_active_rows(database: FixtureTransactions) -> None:
    async def run() -> None:
        old = (b"a" * 32, 638.0)
        active = (b"b" * 32, 700.001)
        database.ledger = [old, old, old, active]
        assert await database.store().cleanup(2) == 2
        assert database.ledger == [old, active]
        assert await database.store().cleanup(2) == 1
        assert database.ledger == [active]
        with pytest.raises(ValueError):
            await database.store().cleanup(0)

    asyncio.run(run())
