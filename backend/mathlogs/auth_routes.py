from typing import Annotated, Any, cast

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from starlette.responses import JSONResponse, PlainTextResponse, Response

from .auth import Auth, AuthError, audit, date, first, quiz_flags

router = APIRouter()


class Input(BaseModel):
    model_config = ConfigDict(strict=True, hide_input_in_errors=True, extra="ignore")


class Login(Input):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=4, max_length=200)


class Refresh(Input):
    refreshToken: str = Field(min_length=1, max_length=100)


class Change(Input):
    currentPassword: str = Field(min_length=1, max_length=200)
    newPassword: str = Field(min_length=6, max_length=200)


def service(request: Request) -> Auth:
    return cast(Auth, request.app.state.auth)


AuthDep = Annotated[Auth, Depends(service)]


def bearer(request: Request) -> str:
    value = request.headers.get("authorization", "")
    if not value:
        raise AuthError(401, "Unauthorized", bearer=True)
    scheme, _, token = value.partition(" ")
    if scheme.lower() != "bearer" or not token or any(c.isspace() for c in token):
        raise AuthError(403, "Forbidden", bearer=True)
    return token


def limit(request: Request, auth: Auth, bucket: str, count: int = 20) -> None:
    auth.limiter.check(bucket, request.client.host if request.client else "unknown", count, 900)


async def handle_auth_error(request: Request, error: AuthError) -> Response:
    audit(f"denied_{error.status}")
    if error.bearer and error.message in {"Unauthorized", "Forbidden"}:
        return PlainTextResponse(error.message, status_code=error.status)
    return JSONResponse({"error": error.message}, status_code=error.status)


@router.post("/api/auth/login")
async def login(request: Request, body: Login, auth: AuthDep) -> dict[str, Any]:
    limit(request, auth, "login")
    result = await auth.login(body.username, body.password)
    audit("login")
    return result


@router.post("/api/auth/refresh")
async def refresh(request: Request, body: Refresh, auth: AuthDep) -> dict[str, Any]:
    limit(request, auth, "refresh", 60)
    result = await auth.rotate(body.refreshToken)
    audit("rotation")
    return result


@router.post("/api/auth/logout")
async def logout(request: Request, body: Refresh, auth: AuthDep) -> dict[str, bool]:
    await auth.logout(bearer(request), body.refreshToken)
    audit("logout")
    return {"success": True}


@router.post("/api/auth/change-password")
async def change_password(request: Request, body: Change, auth: AuthDep) -> dict[str, Any]:
    limit(request, auth, "change")
    result = await auth.change(bearer(request), body.currentPassword, body.newPassword)
    audit("password_change")
    return result


@router.get("/api/auth/me")
async def profile(request: Request, auth: AuthDep) -> dict[str, Any]:
    async with auth.sessions.session() as db:
        _, row = await auth.staff_token(db, bearer(request))
    return profile_payload(row)


def profile_payload(row: dict[str, Any]) -> dict[str, Any]:
    config = row["config"] if isinstance(row["config"], dict) else {}
    quiz, enterprise = quiz_flags(row)
    pro = quiz or enterprise
    caps = {
        "coreWorkspace": True,
        "offlineReads": True,
        "offlineWrites": True,
        "studentAddition": True,
        "quizCreditTopUps": pro,
        "onlineQuizDelivery": pro,
        "aiQuizGeneration": pro,
        "scanMarks": pro,
        "whatsappInvites": pro,
        "whatsappReminders": pro,
        "whatsappGroupLinks": pro,
    }
    return {
        "username": row["teacherName"] or row["username"],
        "email": row["email"] or "",
        "phone": row["phoneNumber"] or "",
        "instituteName": row["instituteName"] or "",
        "planName": "Pro" if pro else "Basic",
        "productPlan": "PRO" if pro else "BASIC",
        "capabilities": caps,
        "unlimitedStudents": True,
        "planStartDate": date(row["planStartDate"]),
        "planExpiryDate": date(row["planExpiryDate"]),
        "logo": config.get("logo"),
    }


class ProfileUpdate(Input):
    teacherName: str = Field(min_length=1, max_length=150)
    instituteName: str = Field(min_length=1, max_length=150)
    email: str = Field(default="", max_length=200)


@router.patch("/api/auth/me")
async def update_profile(request: Request, body: ProfileUpdate, auth: AuthDep) -> dict[str, Any]:
    limit(request, auth, "profile_change")
    if not body.teacherName.strip() or not body.instituteName.strip():
        raise AuthError(400, "Validation failed")
    email = body.email.strip().lower()
    if email and (email.count("@") != 1 or any(ch.isspace() for ch in email)):
        raise AuthError(400, "Invalid email address")
    async with auth.sessions.transaction() as db:
        actor, acct = await auth.staff_token(db, bearer(request), lock=True)
        if actor.role != "INSTITUTE_ADMIN" or actor.institute_id is None:
            raise AuthError(403, "Forbidden", bearer=True)
        if email != (acct["email"] or "").strip().lower():
            raise AuthError(409, "Recovery address changes require separate verification")
        updated = await first(
            db,
            """
            UPDATE public."Institute" SET "teacherName"=:teacher,name=:name,
                "updatedAt"=CURRENT_TIMESTAMP
            WHERE id=:tenant AND status='ACTIVE' RETURNING id
            """,
            tenant=actor.institute_id,
            teacher=body.teacherName.strip(),
            name=body.instituteName.strip(),
        )
        if updated is None:
            raise AuthError(403, "Forbidden", bearer=True)
    account = acct | {
        "teacherName": body.teacherName.strip(),
        "instituteName": body.instituteName.strip(),
        "email": email,
    }
    result = profile_payload(account)
    return {"success": True} | {
        k: v
        for k, v in result.items()
        if k
        not in {
            "planName",
            "unlimitedStudents",
            "planStartDate",
            "planExpiryDate",
        }
    }
