"""Reference decisions for the proposed assessment contract. No application routes or writes."""

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal


@dataclass(frozen=True)
class Principal:
    learner_id: str
    institute_id: str
    currently_authorized: bool


@dataclass(frozen=True)
class Pin:
    kind: Literal["question", "visual", "grading"]
    revision: str
    sha256: str


@dataclass(frozen=True)
class Question:
    revision: Pin
    variant: str
    ordered_options: tuple[str, ...]
    visuals: tuple[Pin, ...] = ()


@dataclass(frozen=True)
class Receipt:
    receipt_id: str
    operation_id: str
    answer_revision: int
    writer_generation: int


@dataclass(frozen=True)
class Attempt:
    attempt_id: str
    learner_id: str
    institute_id: str
    deadline: datetime
    questions: tuple[Question, ...]
    grading: Pin
    answer_revision: int
    writer_generation: int
    receipt: Receipt | None = None


class Rejected(ValueError):
    pass


def original_deadline(
    started: datetime, duration: timedelta, hard_close: datetime | None
) -> datetime:
    """Compute at creation and persist once. Later decisions only read the stored value."""
    if started.utcoffset() is None or duration <= timedelta(0):
        raise ValueError("Invalid initial attempt deadline")
    start = started.astimezone(UTC)
    duration_end = start + duration
    if hard_close is None:
        return duration_end
    if hard_close.utcoffset() is None or hard_close.astimezone(UTC) <= start:
        raise ValueError("Invalid initial attempt deadline")
    return min(duration_end, hard_close.astimezone(UTC))


def authorize(principal: Principal, attempt: Attempt, requested_attempt: str) -> None:
    if not principal.currently_authorized or (
        principal.learner_id,
        principal.institute_id,
        requested_attempt,
    ) != (
        attempt.learner_id,
        attempt.institute_id,
        attempt.attempt_id,
    ):
        raise Rejected("ATTEMPT_UNAVAILABLE")


def require_pins(attempt: Attempt, loaded: frozenset[Pin]) -> None:
    missing = not attempt.questions or attempt.grading.kind != "grading"
    required = [attempt.grading]
    for question in attempt.questions:
        missing |= (
            question.revision.kind != "question"
            or not question.variant
            or not question.ordered_options
            or len(set(question.ordered_options)) != len(question.ordered_options)
            or any(visual.kind != "visual" for visual in question.visuals)
        )
        required.extend((question.revision, *question.visuals))
    if missing or any(
        not pin.revision or not re.fullmatch(r"[0-9a-f]{64}", pin.sha256) or pin not in loaded
        for pin in required
    ):
        raise Rejected("ATTEMPT_CONTENT_UNAVAILABLE")


def recover(
    principal: Principal, attempt: Attempt, requested_attempt: str, loaded: frozenset[Pin]
) -> Attempt:
    """Read the exact authorized attempt. The HTTP mapper must omit private grading material."""
    authorize(principal, attempt, requested_attempt)
    require_pins(attempt, loaded)
    return attempt


def submit(
    principal: Principal,
    attempt: Attempt,
    requested_attempt: str,
    loaded: frozenset[Pin],
    server_now: datetime,
    operation_id: str,
    expected_revision: int,
    writer_generation: int,
) -> Receipt | Literal["finalize_accepted_revision"]:
    """Decide inside a locked transaction. A successful new decision grades once and commits a receipt."""
    authorize(principal, attempt, requested_attempt)
    if not operation_id or expected_revision < 0 or writer_generation < 0:
        raise Rejected("INVALID_SUBMISSION")
    if attempt.receipt is not None:
        if (
            attempt.receipt.operation_id,
            attempt.receipt.answer_revision,
            attempt.receipt.writer_generation,
        ) == (
            operation_id,
            expected_revision,
            writer_generation,
        ):
            return attempt.receipt
        raise Rejected("ATTEMPT_FINALIZED")
    if server_now.utcoffset() is None or attempt.deadline.utcoffset() is None:
        raise ValueError("The server clock and stored deadline require timezones")
    if server_now.astimezone(UTC) >= attempt.deadline.astimezone(UTC):
        raise Rejected("ATTEMPT_DEADLINE_ELAPSED")
    if expected_revision != attempt.answer_revision:
        raise Rejected("ANSWER_REVISION_CONFLICT")
    if writer_generation != attempt.writer_generation:
        raise Rejected("ATTEMPT_WRITER_CONFLICT")
    require_pins(attempt, loaded)
    return "finalize_accepted_revision"


def finalize_elapsed(
    attempt: Attempt, loaded: frozenset[Pin], server_now: datetime
) -> Receipt | Literal["finalize_accepted_revision"] | None:
    """Called by the authorized expiry worker under the same attempt lock as manual submit."""
    if attempt.receipt is not None:
        return attempt.receipt
    if server_now.utcoffset() is None or attempt.deadline.utcoffset() is None:
        raise ValueError("The server clock and stored deadline require timezones")
    if server_now.astimezone(UTC) < attempt.deadline.astimezone(UTC):
        return None
    require_pins(attempt, loaded)
    return "finalize_accepted_revision"
