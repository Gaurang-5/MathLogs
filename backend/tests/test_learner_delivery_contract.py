from dataclasses import replace
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from scripts.learner_delivery_contract import (
    Attempt,
    Pin,
    Principal,
    Question,
    Receipt,
    Rejected,
    finalize_elapsed,
    original_deadline,
    recover,
    submit,
)

START = datetime(2026, 1, 1, tzinfo=UTC)
CUTOFF = START + timedelta(minutes=15)
QUESTION = Pin("question", "q1", "a" * 64)
VISUAL = Pin("visual", "v1", "b" * 64)
GRADING = Pin("grading", "g1", "c" * 64)
PINS = frozenset({QUESTION, VISUAL, GRADING})
LEARNER = Principal("learner-a", "institute-a", True)
ATTEMPT = Attempt(
    "attempt-a",
    "learner-a",
    "institute-a",
    CUTOFF,
    (Question(QUESTION, "variant-version-1", ("b", "a"), (VISUAL,)),),
    GRADING,
    4,
    2,
)


def test_deadline_is_set_at_creation_and_never_rederived_on_recovery() -> None:
    assert original_deadline(START, timedelta(minutes=15), None) == CUTOFF
    assert original_deadline(START, timedelta(hours=2), CUTOFF) == CUTOFF
    assert recover(LEARNER, ATTEMPT, "attempt-a", PINS).deadline == CUTOFF
    with pytest.raises(ValueError, match="Invalid initial"):
        original_deadline(START, timedelta(minutes=15), START)
    with pytest.raises(Rejected, match="DEADLINE_ELAPSED"):
        submit(LEARNER, ATTEMPT, "attempt-a", PINS, CUTOFF, "op-a", 4, 2)


def test_deadline_duration_is_absolute_through_a_daylight_saving_transition() -> None:
    start = datetime(2026, 11, 1, 1, 45, tzinfo=ZoneInfo("America/New_York"))
    assert original_deadline(start, timedelta(minutes=30), None) == datetime(
        2026, 11, 1, 6, 15, tzinfo=UTC
    )


@pytest.mark.parametrize("lost_pin", [QUESTION, VISUAL, GRADING])
def test_missing_or_replaced_pin_fails_recovery_and_submit(lost_pin: Pin) -> None:
    replacements = PINS - {lost_pin} | {replace(lost_pin, sha256="f" * 64)}
    with pytest.raises(Rejected, match="CONTENT_UNAVAILABLE"):
        recover(LEARNER, ATTEMPT, "attempt-a", replacements)
    with pytest.raises(Rejected, match="CONTENT_UNAVAILABLE"):
        submit(LEARNER, ATTEMPT, "attempt-a", replacements, START, "op-a", 4, 2)
    assert ATTEMPT.questions[0].ordered_options == ("b", "a")


def test_finalization_uses_the_accepted_answer_revision_and_replays_only_the_receipt() -> None:
    assert (
        submit(LEARNER, ATTEMPT, "attempt-a", PINS, START, "op-a", 4, 2)
        == "finalize_accepted_revision"
    )
    with pytest.raises(Rejected, match="ANSWER_REVISION_CONFLICT"):
        submit(LEARNER, ATTEMPT, "attempt-a", PINS, START, "op-a", 5, 2)
    receipt = Receipt("receipt-a", "op-a", 4, 2)
    committed = replace(ATTEMPT, receipt=receipt)
    assert submit(LEARNER, committed, "attempt-a", PINS, CUTOFF, "op-a", 4, 2) is receipt
    assert recover(LEARNER, committed, "attempt-a", PINS).receipt is receipt
    with pytest.raises(Rejected, match="ATTEMPT_FINALIZED"):
        submit(LEARNER, committed, "attempt-a", PINS, CUTOFF, "op-b", 4, 2)
    with pytest.raises(Rejected, match="ATTEMPT_FINALIZED"):
        submit(LEARNER, committed, "attempt-a", PINS, CUTOFF, "op-a", 5, 2)


@pytest.mark.parametrize(
    "subject",
    [
        replace(LEARNER, currently_authorized=False),
        replace(LEARNER, learner_id="sibling"),
        replace(LEARNER, institute_id="other-institute"),
    ],
)
def test_authorization_precedes_every_read_including_receipt_replay(subject: Principal) -> None:
    committed = replace(ATTEMPT, receipt=Receipt("receipt-a", "op-a", 4, 2))
    with pytest.raises(Rejected, match="ATTEMPT_UNAVAILABLE"):
        recover(subject, committed, "attempt-a", frozenset())
    with pytest.raises(Rejected, match="ATTEMPT_UNAVAILABLE"):
        submit(subject, committed, "attempt-a", PINS, CUTOFF, "op-a", 4, 2)


def test_locked_finalizer_uses_the_same_cutoff_and_receipt_as_manual_submit() -> None:
    assert finalize_elapsed(ATTEMPT, PINS, CUTOFF - timedelta(microseconds=1)) is None
    assert finalize_elapsed(ATTEMPT, PINS, CUTOFF) == "finalize_accepted_revision"
    with pytest.raises(Rejected, match="ATTEMPT_WRITER_CONFLICT"):
        submit(LEARNER, ATTEMPT, "attempt-a", PINS, START, "op-a", 4, 1)
    manual_won = replace(ATTEMPT, receipt=Receipt("receipt-a", "op-a", 4, 2))
    assert finalize_elapsed(manual_won, PINS, CUTOFF) is manual_won.receipt
    deadline_won = replace(ATTEMPT, receipt=Receipt("receipt-a", "deadline", 4, 2))
    with pytest.raises(Rejected, match="ATTEMPT_FINALIZED"):
        submit(LEARNER, deadline_won, "attempt-a", PINS, CUTOFF, "op-a", 4, 2)
    assert recover(LEARNER, deadline_won, "attempt-a", PINS).receipt is deadline_won.receipt
