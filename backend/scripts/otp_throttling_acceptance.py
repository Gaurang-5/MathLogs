"""Reference outcomes for synthetic OTP tests while application wiring is held."""

from collections.abc import Iterable
from enum import Enum
from typing import Literal

Action = Literal["send", "verify"]

# Proposed synthetic limits. Production and shared client behavior remain gated.
LIMITS: dict[Action, tuple[int, int, int, int]] = {
    "send": (500, 5, 3, 3),
    "verify": (1500, 10, 6, 6),
}


class Admission(Enum):
    ALLOW = "allow"
    SOURCE_LIMIT = "source_limit"
    IDENTITY_LIMIT = "identity_limit"


def expected_admission(
    action: Action,
    now: int,
    *,
    source: Iterable[int],
    destination: Iterable[int],
    purpose: Iterable[int],
    account_or_shadow: Iterable[int],
) -> Admission:
    """Evaluate committed synthetic timestamps in integer UTC seconds.

    The eventual fixture must derive these streams from committed reservations.
    This oracle deliberately has no database, application, or side effects.
    """
    source_max, *identity_max = LIMITS[action]
    source_start = (now // 60 - 5) * 60
    if sum(source_start <= t <= now for t in source) >= source_max:
        return Admission.SOURCE_LIMIT

    for budget, maximum in zip(
        (destination, purpose, account_or_shadow), identity_max, strict=True
    ):
        if sum(now - 300 < t <= now for t in budget) >= maximum:
            return Admission.IDENTITY_LIMIT
    return Admission.ALLOW
