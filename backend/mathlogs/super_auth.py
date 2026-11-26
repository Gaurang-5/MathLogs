"""The privileged session-revocation path for the synthetic local backend."""

import secrets
from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Request
from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from .auth import Actor, Auth, AuthError, audit, date, execute, first, now
from .auth_routes import AuthDep, Input, bearer, limit
from .identity import EMAIL, Identity, contact
from .identity_routes import IdentityDep
from .policies import require_super_admin

router = APIRouter(prefix="/api/super-admin")


class Challenge(Input):
    actionClass: Literal["SYSTEM_SESSION_REVOKE", "SUPPORT_SESSION"]


class VerifyChallenge(Input):
    challengeId: str = Field(min_length=1, max_length=100)
    otp: str = Field(pattern=r"^[0-9]{6}$")


class Reason(Input):
    reason: str = Field(min_length=10, max_length=250)


class SupportStart(Reason):
    instituteId: str = Field(min_length=1, max_length=100)
    ticketId: str | None = Field(default=None, min_length=1, max_length=100)
    caseId: str | None = Field(default=None, min_length=1, max_length=100)


async def consume_challenge(
    request: Request,
    db: AsyncSession,
    actor: Actor,
    identity: Identity,
    action: str,
    at: datetime,
) -> None:
    cid = request.headers.get("x-superadmin-challenge", "")
    if not cid or len(cid) > 100:
        raise AuthError(403, "REAUTH_REQUIRED")
    valid = await first(
        db,
        """
        UPDATE public."SuperAdminReauthChallenge" SET "consumedAt"=:at
        WHERE id=:id AND "adminId"=:admin AND "otpHash"=:hash AND "expiresAt">:at
            AND "consumedAt" IS NULL AND "verifiedAt" IS NOT NULL AND "actionClass"=:action
        RETURNING id
        """,
        at=at,
        id=cid,
        admin=actor.id,
        action=action,
        hash=identity.mac(f"reauth-proof:{cid}:{actor.session_id}"),
    )
    if not valid:
        raise AuthError(403, "REAUTH_REQUIRED")


@router.post("/security/reauth/send")
async def send(
    request: Request, body: Challenge, auth: AuthDep, identity: IdentityDep
) -> dict[str, Any]:
    limit(request, auth, "super_reauth")
    code = f"{secrets.randbelow(1_000_000):06d}"
    cid = str(uuid4())
    at = now()
    expires = at + timedelta(minutes=5)
    async with auth.sessions.transaction() as db:
        actor, account = await auth.staff_token(db, bearer(request), lock=True)
        require_super_admin(actor)
        identity.require_sink()
        try:
            recipient = contact(account["username"])
        except AuthError:
            raise AuthError(409, "SUPERADMIN_RECOVERY_CHANNEL_MISSING") from None
        if await first(
            db,
            """
            SELECT id FROM public."SuperAdminReauthChallenge" WHERE "adminId"=:actor
            AND "actionClass"=:action AND "consumedAt" IS NULL AND "createdAt">:cutoff
            """,
            actor=actor.id,
            action=body.actionClass,
            cutoff=at - timedelta(seconds=60),
        ):
            raise AuthError(429, "REAUTH_RESEND_COOLDOWN")
        await execute(
            db,
            """
            UPDATE public."SuperAdminReauthChallenge" SET "consumedAt"=:at
            WHERE "adminId"=:actor AND "actionClass"=:action AND "consumedAt" IS NULL
            """,
            at=at,
            actor=actor.id,
            action=body.actionClass,
        )
        await execute(
            db,
            """
            INSERT INTO public."SuperAdminReauthChallenge" (id,"adminId","actionClass","otpHash","expiresAt")
            VALUES (:id,:actor,:action,:hash,:expires)
            """,
            id=cid,
            actor=actor.id,
            action=body.actionClass,
            hash=identity.mac(f"reauth:{cid}:{actor.session_id}:{code}"),
            expires=expires,
        )
    assert identity.sink is not None
    try:
        identity.sink("super_reauth", recipient, code)
    except Exception:
        async with auth.sessions.transaction() as db:
            await execute(
                db,
                """UPDATE public."SuperAdminReauthChallenge" SET "consumedAt"=:at
                WHERE id=:id AND "verifiedAt" IS NULL AND "consumedAt" IS NULL""",
                at=now(),
                id=cid,
            )
        raise AuthError(503, "REAUTH_DELIVERY_FAILED") from None
    return {
        "success": True,
        "data": {
            "challengeId": cid,
            "expiresAt": date(expires),
            "deliveryChannel": "EMAIL" if EMAIL.fullmatch(recipient) else "WHATSAPP",
            "destinationMasked": f"•••{recipient[-2:]}",
        },
    }


@router.post("/security/reauth/verify")
async def verify(
    request: Request, body: VerifyChallenge, auth: AuthDep, identity: IdentityDep
) -> dict[str, Any]:
    limit(request, auth, "super_verify")
    at = now()
    async with auth.sessions.transaction() as db:
        actor, _ = await auth.staff_token(db, bearer(request), lock=True)
        require_super_admin(actor)
        valid = await first(
            db,
            """
            UPDATE public."SuperAdminReauthChallenge" SET "verifiedAt"=:at,"otpHash"=:binding
            WHERE id=:id AND "adminId"=:admin AND "otpHash"=:hash AND "expiresAt">:at AND
                "consumedAt" IS NULL AND "lockedAt" IS NULL AND "verifiedAt" IS NULL AND attempts<5
            RETURNING "actionClass"
            """,
            id=body.challengeId,
            admin=actor.id,
            at=at,
            hash=identity.mac(f"reauth:{body.challengeId}:{actor.session_id}:{body.otp}"),
            binding=identity.mac(f"reauth-proof:{body.challengeId}:{actor.session_id}"),
        )
        if not valid:
            await execute(
                db,
                """
                UPDATE public."SuperAdminReauthChallenge" SET attempts=attempts+1,
                    "lockedAt"=CASE WHEN attempts+1>=5 THEN :at ELSE NULL END
                WHERE id=:id AND "adminId"=:admin AND "expiresAt">:at AND "lockedAt" IS NULL
                    AND "consumedAt" IS NULL AND "verifiedAt" IS NULL
                """,
                id=body.challengeId,
                admin=actor.id,
                at=at,
            )
    if not valid:
        raise AuthError(400, "REAUTH_CODE_INVALID")
    return {
        "success": True,
        "data": {
            "challengeId": body.challengeId,
            "verifiedAt": date(at),
            "actionClass": valid["actionClass"],
        },
    }


@router.post("/system/sessions/{session_id}/revoke")
async def revoke(
    request: Request, session_id: str, body: Reason, auth: AuthDep, identity: IdentityDep
) -> dict[str, Any]:
    if len(body.reason.strip()) < 10:
        raise AuthError(400, "REASON_REQUIRED")
    async with auth.sessions.transaction() as db:
        actor, _ = await auth.staff_token(db, bearer(request), lock=True)
        require_super_admin(actor)
        at = now()
        await consume_challenge(request, db, actor, identity, "SYSTEM_SESSION_REVOKE", at)
        target = await first(
            db,
            """
            SELECT s."adminId",a.username FROM public."AdminSession" s JOIN public."Admin" a ON a.id=s."adminId"
            WHERE s.id=:sid AND a.role='SUPER_ADMIN' AND a."instituteId" IS NULL
            """,
            sid=session_id,
        )
        if not target:
            raise AuthError(404, "SESSION_NOT_FOUND")
        await auth._account(db, target["adminId"], lock=True)
        revoked = await first(
            db,
            """
            UPDATE public."AdminSession" SET "revokedAt"=:at WHERE id=:sid AND "revokedAt" IS NULL
            AND EXISTS (SELECT 1 FROM public."Admin" WHERE id="AdminSession"."adminId"
                AND role='SUPER_ADMIN' AND "instituteId" IS NULL) RETURNING id
            """,
            at=at,
            sid=session_id,
        )
        if not revoked:
            raise AuthError(409, "SESSION_ALREADY_REVOKED")
        await execute(
            db, 'DELETE FROM public."RefreshToken" WHERE "sessionId"=:sid', sid=session_id
        )
        await execute(
            db,
            """
            INSERT INTO public."SuperAdminAuditLog" (id,action,"entityType","entityId","actorAdminId","correlationId")
            VALUES (:id,'SYSTEM_SESSION_REVOKED','AdminSession',:sid,:actor,:correlation)
            """,
            id=str(uuid4()),
            sid=session_id,
            actor=actor.id,
            correlation=request.state.request_id,
        )
    audit("super_session_revoked")
    return {
        "success": True,
        "data": {
            "id": session_id,
            "revokedAt": date(at),
            "admin": {"id": target["adminId"], "username": target["username"]},
        },
    }


SUPPORT_COLS = """
    id, "adminId", "instituteId", "ticketId", "caseId", reason, "createdAt", "expiresAt",
    "endedAt", "endReason"
"""


def support_payload(row: dict[str, Any]) -> dict[str, Any]:
    return row | {field: date(row[field]) for field in ("createdAt", "expiresAt", "endedAt")}


async def support_audit(
    db: AsyncSession, request: Request, row: dict[str, Any], action: str
) -> None:
    await execute(
        db,
        """
        INSERT INTO public."SuperAdminAuditLog"
        (id,action,"entityType","entityId","actorAdminId","instituteId","supportSessionId","correlationId")
        VALUES (:id,:action,'SuperAdminSupportSession',:sid,:admin,:tenant,:sid,:correlation)
        """,
        id=str(uuid4()),
        action=action,
        sid=row["id"],
        admin=row["adminId"],
        tenant=row["instituteId"],
        correlation=request.state.request_id,
    )


@router.post("/support-sessions", status_code=201)
async def start_support(
    request: Request, body: SupportStart, auth: AuthDep, identity: IdentityDep
) -> dict[str, Any]:
    if len(body.reason.strip()) < 10 or (body.ticketId and body.caseId):
        raise AuthError(400, "SUPPORT_SESSION_LINK_INVALID")
    async with auth.sessions.transaction() as db:
        actor, _ = await auth.staff_token(db, bearer(request), lock=True)
        require_super_admin(actor)
        at = now()
        await consume_challenge(request, db, actor, identity, "SUPPORT_SESSION", at)
        if not await first(
            db,
            """SELECT id FROM public."Institute" WHERE id=:id AND status='ACTIVE'""",
            id=body.instituteId,
        ):
            raise AuthError(404, "INSTITUTE_NOT_FOUND")
        for relation, resource in (("SupportTicket", body.ticketId), ("InternalCase", body.caseId)):
            if resource and not await first(
                db,
                f'SELECT id FROM public."{relation}" WHERE id=:id AND "instituteId"=:tenant',
                id=resource,
                tenant=body.instituteId,
            ):
                raise AuthError(400, "SUPPORT_SESSION_LINK_INVALID")
        local_reason = body.reason.strip()
        row = await first(
            db,
            f"""
            INSERT INTO public."SuperAdminSupportSession"
                (id,"adminId","instituteId","ticketId","caseId",reason,"expiresAt")
            VALUES (:id,:admin,:tenant,:ticket,:case,:reason,:expires)
            RETURNING {SUPPORT_COLS}
            """,
            id=str(uuid4()),
            admin=actor.id,
            tenant=body.instituteId,
            ticket=body.ticketId,
            case=body.caseId,
            reason=local_reason,
            expires=at + timedelta(minutes=15),
        )
        assert row is not None
        await support_audit(db, request, row, "SUPPORT_SESSION_STARTED")
        token = auth.issue(
            {
                "kind": "SUPPORT_SESSION",
                "role": "INSTITUTE_ADMIN",
                "sessionId": row["id"],
                "actorAdminId": actor.id,
                "operatorSessionId": actor.session_id,
                "instituteId": body.instituteId,
            },
            900,
        )
    audit("support_session_started")
    return {"success": True, "data": {"session": support_payload(row), "supportToken": token}}


@router.delete("/support-sessions/{session_id}")
async def end_support(
    request: Request, session_id: str, body: Reason, auth: AuthDep
) -> dict[str, Any]:
    if len(body.reason.strip()) < 10:
        raise AuthError(400, "REASON_REQUIRED")
    async with auth.sessions.transaction() as db:
        actor, _ = await auth.staff_token(db, bearer(request), lock=True)
        require_super_admin(actor)
        row = await first(
            db,
            f"""
            UPDATE public."SuperAdminSupportSession" SET "endedAt"=:at,"endReason"='MANUAL'
            WHERE id=:sid AND "adminId"=:admin AND "endedAt" IS NULL RETURNING {SUPPORT_COLS}
            """,
            at=now(),
            sid=session_id,
            admin=actor.id,
        )
        if not row:
            raise AuthError(404, "SUPPORT_SESSION_NOT_FOUND")
        await support_audit(db, request, row, "SUPPORT_SESSION_ENDED")
    audit("support_session_ended")
    return {"success": True, "data": support_payload(row)}


async def support_actor(auth: Auth, db: AsyncSession, token: str, institute_id: str) -> Actor:
    """Resolve a scoped support principal without promoting it to ordinary staff."""
    claims = auth.claims(token, 900)
    if (
        claims.get("kind") != "SUPPORT_SESSION"
        or claims.get("instituteId") != institute_id
        or not all(
            isinstance(claims.get(key), str)
            for key in ("actorAdminId", "sessionId", "operatorSessionId")
        )
    ):
        raise AuthError(403, "Forbidden", bearer=True)
    found = await first(
        db,
        """
        SELECT s.id FROM public."SuperAdminSupportSession" s
        JOIN public."Admin" a ON a.id=s."adminId" AND a.role='SUPER_ADMIN' AND a."instituteId" IS NULL
        JOIN public."AdminSession" operator ON operator."adminId"=a.id AND operator.id=:operator
            AND operator."revokedAt" IS NULL AND operator."expiresAt">:at
        JOIN public."Institute" i ON i.id=s."instituteId" AND i.status='ACTIVE'
        WHERE s.id=:id AND a.id=:admin AND i.id=:tenant AND s."endedAt" IS NULL AND s."expiresAt">:at
        """,
        operator=claims["operatorSessionId"],
        at=now(),
        id=claims["sessionId"],
        admin=claims["actorAdminId"],
        tenant=institute_id,
    )
    if not found:
        raise AuthError(403, "Forbidden", bearer=True)
    return Actor(claims["actorAdminId"], "SUPPORT_SESSION", institute_id, claims["sessionId"])
