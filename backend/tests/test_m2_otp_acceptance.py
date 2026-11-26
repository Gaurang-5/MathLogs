"""Check the test oracle without loading the application or opening a socket."""

import pytest

from scripts.otp_throttling_acceptance import Action, Admission, expected_admission


def decision(
    action: Action,
    now: int = 656,
    *,
    source: list[int] | None = None,
    destination: list[int] | None = None,
    purpose: list[int] | None = None,
    account: list[int] | None = None,
) -> Admission:
    return expected_admission(
        action,
        now,
        source=source or [],
        destination=destination or [],
        purpose=purpose or [],
        account_or_shadow=account or [],
    )


@pytest.mark.parametrize(("action", "limit"), [("send", 500), ("verify", 1500)])
def test_source_budget_supports_classroom_and_has_distinct_caps(action: Action, limit: int) -> None:
    assert decision(action, source=[650] * 200) is Admission.ALLOW
    assert decision(action, source=[650] * (limit - 1)) is Admission.ALLOW
    assert decision(action, source=[650] * limit) is Admission.SOURCE_LIMIT


def test_source_window_releases_capacity_at_five_minutes() -> None:
    assert decision("send", now=599, source=[300] * 500) is Admission.SOURCE_LIMIT
    assert decision("send", now=600, source=[300] * 500) is Admission.ALLOW


@pytest.mark.parametrize(("action", "limit"), [("send", 5), ("verify", 10)])
def test_destination_window_spans_the_wall_clock_boundary(action: Action, limit: int) -> None:
    assert decision(action, now=656, destination=[357] * limit) is Admission.IDENTITY_LIMIT
    assert decision(action, now=657, destination=[357] * limit) is Admission.ALLOW


@pytest.mark.parametrize(("action", "limit"), [("send", 3), ("verify", 6)])
def test_purpose_and_known_or_shadow_account_are_independent(action: Action, limit: int) -> None:
    assert decision(action, purpose=[650] * limit) is Admission.IDENTITY_LIMIT
    assert decision(action, account=[650] * limit) is Admission.IDENTITY_LIMIT
    assert decision(action, account=[650] * (limit - 1)) is Admission.ALLOW


def test_unresolved_guardian_uses_shared_destination_before_account_selection() -> None:
    guardian_stream = [650] * 5
    assert decision("send", destination=guardian_stream, account=[]) is Admission.IDENTITY_LIMIT
    assert decision("send", destination=[650], account=[650] * 3) is Admission.IDENTITY_LIMIT
    assert decision("send", destination=[650], account=[]) is Admission.ALLOW
