"""Tenant predicates for future local routes. A caller cannot supply the actor's tenant."""

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from .auth import Actor, AuthError, first, now, rows


def tenant(actor: Actor, requested: str | None = None) -> str:
    if actor.institute_id is None or (requested is not None and actor.institute_id != requested):
        raise AuthError(403, "Forbidden", bearer=True)
    return actor.institute_id


def require_super_admin(actor: Actor) -> None:
    if actor.role != "SUPER_ADMIN" or actor.institute_id is not None or not actor.session_id:
        raise AuthError(403, "Forbidden", bearer=True)


async def staff_batch(db: AsyncSession, actor: Actor, batch_id: str) -> None:
    found = await first(
        db,
        """
        SELECT id FROM public."Batch" WHERE id=:id AND "instituteId"=:tenant
        AND (:admin OR "teacherId"=:actor)
        """,
        id=batch_id,
        tenant=tenant(actor),
        admin=actor.role == "INSTITUTE_ADMIN",
        actor=actor.id,
    )
    if actor.role not in {"TEACHER", "INSTITUTE_ADMIN"} or found is None:
        raise AuthError(404, "Resource not found")


async def staff_exam(db: AsyncSession, actor: Actor, exam_id: str) -> None:
    found = await first(
        db,
        """
        SELECT id FROM public."Test" WHERE id=:id AND "instituteId"=:tenant
        AND (:admin OR "teacherId"=:actor)
        """,
        id=exam_id,
        tenant=tenant(actor),
        admin=actor.role == "INSTITUTE_ADMIN",
        actor=actor.id,
    )
    if actor.role not in {"TEACHER", "INSTITUTE_ADMIN"} or found is None:
        raise AuthError(404, "Resource not found")


async def current_student(
    db: AsyncSession,
    student_id: str,
    institute_id: str,
    batch_id: str | None = None,
) -> list[dict[str, Any]]:
    return await rows(
        db,
        """
        SELECT s.id,s.name,s."humanId", b.id AS "batchId", b.name AS "batchName"
        FROM public."Student" s
        JOIN public."Institute" i ON i.id=s."instituteId" AND i.status='ACTIVE'
        JOIN public."Enrollment" e ON e."studentId"=s.id AND e."instituteId"=i.id
        JOIN public."Batch" b ON b.id=e."batchId" AND b."instituteId"=i.id
        WHERE s.id=:id AND i.id=:tenant AND s.status='ACTIVE' AND e.status='ACTIVE'
        AND e."startedAt"<=:at AND (e."endedAt" IS NULL OR e."endedAt">:at)
        AND (CAST(:batch AS text) IS NULL OR b.id=:batch)
        ORDER BY e."startedAt", b.id
        """,
        id=student_id,
        tenant=institute_id,
        batch=batch_id,
        at=now(),
    )


async def student_batch(db: AsyncSession, actor: Actor, batch_id: str) -> None:
    if actor.role != "STUDENT" or not await current_student(db, actor.id, tenant(actor), batch_id):
        raise AuthError(404, "Resource not found")
