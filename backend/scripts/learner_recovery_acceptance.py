"""Assertions for synthetic learner recovery evidence, independent of the route and schema."""

import re
from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class AttemptEvidence:
    """IDs are synthetic. Digests exclude answer text, credentials and signed URLs."""

    learner_id: str
    institute_id: str
    attempt_id: str
    question_revisions_sha256: str
    variants_sha256: str
    question_order_sha256: str
    option_order_sha256: str
    visual_revisions_sha256: str
    grading_rules_sha256: str
    original_deadline: datetime
    accepted_answer_revision: int
    accepted_answers_sha256: str
    receipt_sha256: str | None


@dataclass(frozen=True)
class RecoveryEffects:
    attempts_created: int
    assessment_writes: int
    optimizer_calls: int
    generator_calls: int
    renderer_calls: int
    provider_calls: int


def assert_recovery_is_read_only(
    before: AttemptEvidence, resumed: AttemptEvidence, effects: RecoveryEffects
) -> None:
    """Compare a committed fixture snapshot and a recovery read after reauthentication."""

    if effects != RecoveryEffects(0, 0, 0, 0, 0, 0):
        raise AssertionError("Recovery performed an assessment write or invoked content generation")
    if not before.learner_id or not before.institute_id or not before.attempt_id:
        raise AssertionError("Missing learner, institute or attempt identity")
    if before.original_deadline.utcoffset() is None:
        raise AssertionError("Missing timezone on original deadline")
    if before.accepted_answer_revision < 0:
        raise AssertionError("Invalid accepted answer revision")
    digests: tuple[str, ...] = (
        before.question_revisions_sha256,
        before.variants_sha256,
        before.question_order_sha256,
        before.option_order_sha256,
        before.visual_revisions_sha256,
        before.grading_rules_sha256,
        before.accepted_answers_sha256,
    )
    if before.receipt_sha256 is not None:
        digests += (before.receipt_sha256,)
    if not all(re.fullmatch(r"[0-9a-f]{64}", digest) for digest in digests):
        raise AssertionError("Invalid evidence digest")
    if before != resumed:
        raise AssertionError("Recovery did not preserve the committed attempt evidence")
