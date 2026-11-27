"""Reader for the proposed Express-owned learner session contract."""

from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from .auth import AuthError, first


async def lock_learner_session(db: AsyncSession, claims: dict[str, Any]) -> None:
    sid = claims.get("sid")
    try:
        if not isinstance(sid, str) or UUID(sid).version != 4:
            raise ValueError
    except ValueError:
        raise AuthError(401, "Unauthorized", bearer=True) from None
    # The caller keeps its transaction open through the protected operation.
    row = await first(
        db,
        """SELECT x.id FROM "StudentPortalSession" x
           JOIN "Student" s ON s.id=x."studentId" AND s."instituteId"=x."instituteId"
           JOIN "Institute" i ON i.id=x."instituteId"
           WHERE x.id=:sid AND x."studentId"=:student AND x."instituteId"=:institute
             AND x."revokedAt" IS NULL AND s.status='ACTIVE' AND i.status='ACTIVE'
           FOR SHARE OF x,s,i""",
        sid=sid,
        student=claims["studentId"],
        institute=claims["instituteId"],
    )
    if not row or not await first(
        db,
        """SELECT id FROM "StudentPortalSession" WHERE id=:sid
           AND "revokedAt" IS NULL AND "expiresAt">clock_timestamp()""",
        sid=sid,
    ):
        raise AuthError(401, "Unauthorized", bearer=True)
