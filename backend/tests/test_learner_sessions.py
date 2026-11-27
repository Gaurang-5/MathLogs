import asyncio
from typing import Any
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from mathlogs.auth import AuthError
from mathlogs.identity import Identity
from mathlogs.learner_sessions import lock_learner_session


def test_express_is_only_enabled_learner_issuer() -> None:
    async def run() -> None:
        auth = Mock()
        flow = Identity(auth, None, learner_sessions_enabled=True)
        for call in (
            flow.student_start("slug", "0000000000"),
            flow.student_verify("slug", "0000000000", "123456"),
            flow.student_select("student", "proof"),
            flow.student_result(Mock(), {}, {}),
        ):
            with pytest.raises(AuthError, match="served by Express"):
                await call
        assert auth.mock_calls == []

    asyncio.run(run())


def test_session_lock_checks_expiry_after_lock(monkeypatch: pytest.MonkeyPatch) -> None:
    async def run() -> None:
        claims: dict[str, Any] = {
            "sid": str(uuid4()),
            "studentId": "learner",
            "instituteId": "tenant",
        }
        query = AsyncMock(side_effect=[{"id": claims["sid"]}, None])
        monkeypatch.setattr("mathlogs.learner_sessions.first", query)
        with pytest.raises(AuthError, match="Unauthorized"):
            await lock_learner_session(Mock(), claims)
        assert "FOR SHARE" in query.call_args_list[0].args[1]
        assert "clock_timestamp()" in query.call_args_list[1].args[1]
        assert query.call_args_list[0].kwargs == {
            "sid": claims["sid"],
            "student": "learner",
            "institute": "tenant",
        }
        query.reset_mock()
        with pytest.raises(AuthError):
            await lock_learner_session(Mock(), {**claims, "sid": "bad"})
        query.assert_not_called()

    asyncio.run(run())
