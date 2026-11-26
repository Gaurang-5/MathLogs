import asyncio
from typing import Any
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import ValidationError
from test_app import adjusted, transport

from mathlogs.database import Database, DatabaseUnavailable
from mathlogs.identity import BAD_PROOF, OTP_MESSAGE, Identity
from mathlogs.main import create_app
from mathlogs.otp_budget import PostgresOtpStore
from mathlogs.settings import Settings

SIGNING_KEY = "fixture-signing-key-" * 2
BUDGET_KEY = "fixture-budget-key-" * 2


def test_fixture_otp_requires_separate_key_and_mock_sink(unit_settings: Settings) -> None:
    auth = adjusted(unit_settings, auth_enabled=True, auth_signing_key=SIGNING_KEY)
    with pytest.raises(ValidationError, match="isolated auth and a separate key"):
        adjusted(unit_settings, fixture_otp_budget_key=BUDGET_KEY)
    for key in ("short", SIGNING_KEY):
        with pytest.raises(ValidationError, match="isolated auth and a separate key"):
            adjusted(auth, fixture_otp_budget_key=key)
    with pytest.raises(RuntimeError, match="injected delivery sink"):
        create_app(adjusted(auth, fixture_otp_budget_key=BUDGET_KEY))


def test_otp_fixture_routes_share_admission_and_fail_closed(
    unit_settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = adjusted(
        unit_settings,
        auth_enabled=True,
        auth_signing_key=SIGNING_KEY,
        fixture_otp_budget_key=BUDGET_KEY,
    )
    approved = True
    fail_identity = False
    learner = [{"id": "first"}]
    reserve = AsyncMock(side_effect=lambda budgets: len(budgets) == 1 or approved)

    async def staff_contacts(*_: Any) -> list[dict[str, str]]:
        if fail_identity:
            raise DatabaseUnavailable("fixture-private-error")
        return [{"id": "staff", "instituteId": "tenant"}]

    async def student_contacts(*_: Any) -> tuple[dict[str, str], list[dict[str, str]]]:
        return {"id": "tenant"}, learner

    monkeypatch.setattr(Database, "check", AsyncMock(return_value=True))
    monkeypatch.setattr(PostgresOtpStore, "reserve", reserve)
    monkeypatch.setattr(Identity, "staff_contacts", staff_contacts)
    monkeypatch.setattr(Identity, "student_contacts", student_contacts)
    start = AsyncMock()
    monkeypatch.setattr(Identity, "staff_start", start)
    monkeypatch.setattr(Identity, "student_start", start)
    monkeypatch.setattr(Identity, "start", start)
    verify = AsyncMock(return_value={"success": True})
    signup_verify = AsyncMock(return_value="synthetic-proof")
    monkeypatch.setattr(Identity, "staff_verify", verify)
    monkeypatch.setattr(Identity, "student_verify", verify)
    monkeypatch.setattr(Identity, "signup_verify", signup_verify)
    app = create_app(settings, otp_sink=Mock())

    async def scenario() -> None:
        nonlocal approved, fail_identity
        phone = {"phone": "1234567890"}
        student = {"instituteSlug": "tenant", "mobileNumber": phone["phone"]}
        async with app.router.lifespan_context(app), transport(app) as client:
            assert app.state.identity.durable_otp
            sources = set()
            identities = []
            for path, body in (
                ("/api/auth/send-otp", phone),
                ("/api/auth/send-mobile-otp", phone),
                ("/api/student-portal/login", student),
                ("/api/auth/send-signup-otp", phone),
                ("/api/onboarding/send-phone-otp", phone),
            ):
                response = await client.post(path, json=body, headers={"X-Forwarded-For": path})
                assert response.status_code == 200
                assert response.json()["message"] == OTP_MESSAGE
                sources.add(reserve.await_args_list[-2].args[0][0].bucket)
                identities.append(reserve.await_args_list[-1].args[0])
            assert start.await_count == 5 and len(sources) == 1
            assert identities[0] == identities[1]
            assert identities[0][0] == identities[2][0]
            assert identities[0][2] != identities[2][2]
            assert identities[0][2] == identities[3][2] == identities[4][2]
            learner.append({"id": "second"})
            assert (await client.post("/api/student-portal/login", json=student)).status_code == 200
            shared = reserve.await_args_list[-1].args[0]
            assert shared[:2] == identities[2][:2] and shared[2] != identities[2][2]

            for path, body in (
                ("/api/auth/verify-otp", phone),
                ("/api/auth/verify-mobile-otp", phone),
                ("/api/student-portal/verify-login-otp", student),
                ("/api/auth/verify-signup-otp", phone),
                ("/api/onboarding/verify-phone-otp", phone),
            ):
                assert (await client.post(path, json=body | {"otp": "000000"})).status_code == 200
            assert verify.await_count == 3 and signup_verify.await_count == 2

            approved = False
            denied = await client.post("/api/auth/verify-otp", json=phone | {"otp": "000000"})
            assert denied.status_code == 400 and denied.json() == {"error": BAD_PROOF}
            assert verify.await_count == 3
            fail_identity = True
            unavailable = await client.post("/api/auth/send-otp", json=phone)
            assert unavailable.status_code == 503
            assert unavailable.json() == {"error": "Verification service unavailable"}
            assert start.await_count == 6

    asyncio.run(scenario())
