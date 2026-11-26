"""Bind fixture login subjects and direct ASGI peers to the PostgreSQL OTP guard."""

from collections.abc import Awaitable, Callable
from functools import partial

from fastapi import Request

from .auth import AuthError
from .identity import Identity
from .otp_budget import DATABASE_ERRORS, OtpAccount, OtpIdentity, OtpPurpose, OtpThrottle


class FixtureOtp:
    def __init__(self, flow: Identity, throttle: OtpThrottle) -> None:
        self._flow = flow
        self._throttle = throttle

    async def _resolve(
        self, purpose: OtpPurpose, destination: str, slug: str | None
    ) -> OtpIdentity:
        async with self._flow.auth.sessions.session() as db:
            if purpose == "student_login":
                assert slug is not None
                institute, students = await self._flow.student_contacts(db, slug, destination)
                if institute is None or not 1 <= len(students) <= 20:
                    return OtpIdentity(False)
                if len(students) == 1:
                    return OtpIdentity(
                        True, OtpAccount("learner", institute["id"], students[0]["id"])
                    )
                return OtpIdentity(True)

            staff = await self._flow.staff_contacts(db, destination)
            if len(staff) == 1:
                row = staff[0]
                return OtpIdentity(True, OtpAccount("staff", row["instituteId"], row["id"]))
            return OtpIdentity(purpose == "signup_otp" or 1 <= len(staff) <= 20)

    async def send(
        self,
        request: Request,
        purpose: OtpPurpose,
        destination: str,
        issue: Callable[[], Awaitable[None]],
        *,
        slug: str | None = None,
    ) -> None:
        try:
            await self._throttle.send(
                purpose,
                destination,
                request.client.host if request.client else "",
                partial(self._resolve, purpose, destination, slug),
                issue,
            )
        except DATABASE_ERRORS:
            raise AuthError(503, "Verification service unavailable") from None

    async def verify[T](
        self,
        request: Request,
        purpose: OtpPurpose,
        destination: str,
        consume: Callable[[], Awaitable[T]],
        *,
        slug: str | None = None,
    ) -> T:
        try:
            return await self._throttle.verify(
                purpose,
                destination,
                request.client.host if request.client else "",
                partial(self._resolve, purpose, destination, slug),
                consume,
            )
        except DATABASE_ERRORS:
            raise AuthError(503, "Verification service unavailable") from None
