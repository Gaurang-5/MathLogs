"""Check the acceptance assertions with synthetic data until a candidate is approved."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from scripts.learner_recovery_acceptance import (
    AttemptEvidence,
    RecoveryEffects,
    assert_recovery_is_read_only,
)

SNAPSHOT = AttemptEvidence(
    learner_id="fixture-learner",
    institute_id="fixture-institute",
    attempt_id="fixture-attempt",
    question_revisions_sha256="1" * 64,
    variants_sha256="2" * 64,
    question_order_sha256="3" * 64,
    option_order_sha256="4" * 64,
    visual_revisions_sha256="5" * 64,
    grading_rules_sha256="6" * 64,
    original_deadline=datetime(2026, 11, 26, 12, tzinfo=UTC),
    accepted_answer_revision=3,
    accepted_answers_sha256="7" * 64,
    receipt_sha256="8" * 64,
)
NO_EFFECTS = RecoveryEffects(0, 0, 0, 0, 0, 0)


@pytest.mark.parametrize("receipt", [None, "8" * 64])
def test_accepts_exact_open_or_submitted_attempt(receipt: str | None) -> None:
    before = replace(SNAPSHOT, receipt_sha256=receipt)
    assert_recovery_is_read_only(before, replace(before), NO_EFFECTS)


@pytest.mark.parametrize(
    "resumed",
    [
        replace(SNAPSHOT, learner_id="different"),
        replace(SNAPSHOT, institute_id="different"),
        replace(SNAPSHOT, attempt_id="different"),
        replace(SNAPSHOT, question_revisions_sha256="0" * 64),
        replace(SNAPSHOT, variants_sha256="0" * 64),
        replace(SNAPSHOT, question_order_sha256="0" * 64),
        replace(SNAPSHOT, option_order_sha256="0" * 64),
        replace(SNAPSHOT, visual_revisions_sha256="0" * 64),
        replace(SNAPSHOT, grading_rules_sha256="0" * 64),
        replace(SNAPSHOT, original_deadline=SNAPSHOT.original_deadline + timedelta(seconds=1)),
        replace(SNAPSHOT, accepted_answer_revision=2),
        replace(SNAPSHOT, accepted_answers_sha256="0" * 64),
        replace(SNAPSHOT, receipt_sha256=None),
    ],
)
def test_rejects_a_changed_recovery_read(resumed: AttemptEvidence) -> None:
    with pytest.raises(AssertionError, match="committed attempt evidence"):
        assert_recovery_is_read_only(SNAPSHOT, resumed, NO_EFFECTS)


@pytest.mark.parametrize(
    "effects",
    [
        replace(NO_EFFECTS, attempts_created=1),
        replace(NO_EFFECTS, assessment_writes=1),
        replace(NO_EFFECTS, optimizer_calls=1),
        replace(NO_EFFECTS, generator_calls=1),
        replace(NO_EFFECTS, renderer_calls=1),
        replace(NO_EFFECTS, provider_calls=1),
    ],
)
def test_rejects_writes_and_regeneration(effects: RecoveryEffects) -> None:
    with pytest.raises(AssertionError, match="performed an assessment write"):
        assert_recovery_is_read_only(SNAPSHOT, SNAPSHOT, effects)
