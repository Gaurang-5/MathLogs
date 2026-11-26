from functools import partial
from typing import Annotated, Any, Literal, cast
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Request
from pydantic import Field

from .auth import AuthError, audit
from .auth_routes import AuthDep, Input, limit
from .fixture_otp import FixtureOtp
from .identity import OTP_MESSAGE, Identity, contact, phone

router = APIRouter()


class Contact(Input):
    phone: str = Field(min_length=1, max_length=200)


class Verify(Contact):
    otp: str = Field(pattern=r"^[0-9]{6}$")


class StaffSelection(Input):
    adminId: str = Field(min_length=1, max_length=100)
    tempAuthToken: str = Field(min_length=1, max_length=4096)


class StudentStart(Input):
    instituteSlug: str = Field(min_length=1, max_length=150)
    mobileNumber: str = Field(min_length=1, max_length=30)


class StudentVerify(StudentStart):
    otp: str = Field(pattern=r"^[0-9]{6}$")


class StudentSelection(Input):
    studentId: str = Field(min_length=1, max_length=100)
    selectionToken: str = Field(min_length=1, max_length=4096)


class Signup(Contact):
    verificationToken: str = Field(min_length=1, max_length=4096)
    instituteName: str = Field(min_length=1, max_length=150)
    teacherName: str = Field(min_length=1, max_length=150)
    email: str = Field(default="", max_length=200)


class Setup(Input):
    token: str = Field(min_length=1, max_length=128)
    coachingFeeMode: Literal["MONTH_COVERAGE", "CURRENT_DUE_BASED"]
    city: str | None = Field(default=None, max_length=120)
    area: str | None = Field(default=None, max_length=120)
    googleMapsUrl: str | None = Field(default=None, max_length=500)
    tagline: str | None = Field(default=None, max_length=250)
    description: str | None = Field(default=None, max_length=250)
    subjectsOffered: list[str] | None = Field(default=None, max_length=40)
    allowedClasses: list[str] | None = Field(default=None, max_length=40)
    requiresGrades: bool | None = None
    isPubliclyListed: bool | None = None


def identity_for(request: Request) -> Identity:
    return cast(Identity, request.app.state.identity)


def fixture_otp_for(request: Request) -> FixtureOtp | None:
    return cast(FixtureOtp | None, getattr(request.app.state, "fixture_otp", None))


IdentityDep = Annotated[Identity, Depends(identity_for)]


@router.post("/api/auth/send-otp")
@router.post("/api/auth/send-mobile-otp")
async def staff_start(
    request: Request, body: Contact, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    fixture = fixture_otp_for(request)
    if fixture is None:
        limit(request, auth, "otp_start")
        await flow.staff_start(body.phone)
    else:
        recipient = contact(body.phone)
        await fixture.send(request, "staff_login", recipient, partial(flow.staff_start, recipient))
    return {"success": True, "message": OTP_MESSAGE}


@router.post("/api/auth/verify-otp")
@router.post("/api/auth/verify-mobile-otp")
async def staff_verify(
    request: Request, body: Verify, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    fixture = fixture_otp_for(request)
    if fixture is None:
        limit(request, auth, "otp_verify")
        result = await flow.staff_verify(body.phone, body.otp)
    else:
        recipient = contact(body.phone)
        result = await fixture.verify(
            request, "staff_login", recipient, partial(flow.staff_verify, recipient, body.otp)
        )
    audit("otp_verified")
    return result


@router.post("/api/auth/select-account")
async def staff_select(
    request: Request, body: StaffSelection, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    limit(request, auth, "staff_select")
    return await flow.staff_select(body.adminId, body.tempAuthToken)


@router.post("/api/student-portal/login")
async def student_start(
    request: Request, body: StudentStart, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    fixture = fixture_otp_for(request)
    if fixture is None:
        limit(request, auth, "student_otp_start", 100)
        await flow.student_start(body.instituteSlug, body.mobileNumber)
    else:
        recipient = phone(body.mobileNumber)
        await fixture.send(
            request,
            "student_login",
            recipient,
            partial(flow.student_start, body.instituteSlug, recipient),
            slug=body.instituteSlug,
        )
    return {"success": True, "requiresOtp": True, "message": OTP_MESSAGE, "student": None}


@router.post("/api/student-portal/verify-login-otp")
async def student_verify(
    request: Request, body: StudentVerify, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    fixture = fixture_otp_for(request)
    if fixture is None:
        limit(request, auth, "student_otp_verify", 100)
        result = await flow.student_verify(body.instituteSlug, body.mobileNumber, body.otp)
    else:
        recipient = phone(body.mobileNumber)
        result = await fixture.verify(
            request,
            "student_login",
            recipient,
            partial(flow.student_verify, body.instituteSlug, recipient, body.otp),
            slug=body.instituteSlug,
        )
    audit("student_otp_verified")
    return result


@router.post("/api/student-portal/select-account")
async def student_select(
    request: Request, body: StudentSelection, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    limit(request, auth, "student_select", 100)
    return await flow.student_select(body.studentId, body.selectionToken)


@router.post("/api/auth/send-signup-otp")
@router.post("/api/onboarding/send-phone-otp")
async def signup_start(
    request: Request, body: Contact, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    fixture = fixture_otp_for(request)
    if fixture is None:
        limit(request, auth, "signup_start")
    recipient = phone(body.phone)
    if fixture is None:
        await flow.start("signup_otp", recipient, recipient)
    else:
        await fixture.send(
            request,
            "signup_otp",
            recipient,
            partial(flow.start, "signup_otp", recipient, recipient),
        )
    return {"success": True, "message": OTP_MESSAGE}


@router.post("/api/auth/verify-signup-otp")
@router.post("/api/onboarding/verify-phone-otp")
async def signup_verify(
    request: Request, body: Verify, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    fixture = fixture_otp_for(request)
    if fixture is None:
        limit(request, auth, "signup_verify")
        token = await flow.signup_verify(body.phone, body.otp)
    else:
        recipient = phone(body.phone)
        token = await fixture.verify(
            request, "signup_otp", recipient, partial(flow.signup_verify, recipient, body.otp)
        )
    return {"success": True, "verificationToken": token}


@router.post("/api/auth/complete-signup", status_code=201)
async def signup(
    request: Request, body: Signup, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    limit(request, auth, "signup")
    row = await flow.signup(
        body.phone, body.verificationToken, body.instituteName, body.teacherName, body.email
    )
    audit("signup")
    return {k: row[k] for k in ("success", "adminId", "role", "token", "refreshToken")} | {
        "message": "Your Basic account is ready."
    }


@router.get("/api/invites/{token}")
async def invite(request: Request, token: str, auth: AuthDep, flow: IdentityDep) -> dict[str, Any]:
    limit(request, auth, "invite")
    async with auth.sessions.session() as db:
        row = await flow.invite(db, token)
    return {"valid": True} | {
        k: row[k]
        for k in (
            "instituteName",
            "teacherName",
            "phoneNumber",
            "email",
            "plan",
            "config",
            "billingCycle",
            "city",
            "area",
            "subjectsOffered",
            "googleMapsUrl",
            "isPubliclyListed",
        )
    }


@router.post("/api/auth/setup-account")
async def activate(
    request: Request, body: Setup, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    limit(request, auth, "activation")
    preferences = body.model_dump(
        exclude_unset=True, exclude={"token", "coachingFeeMode", "description"}
    )
    for name in ("subjectsOffered", "allowedClasses"):
        if name in preferences:
            if preferences[name] is None or any(
                not item.strip() or len(item) > 100 for item in preferences[name]
            ):
                raise AuthError(400, "Invalid signup preferences")
            preferences[name] = [item.strip() for item in preferences[name]]
    for name in ("requiresGrades", "isPubliclyListed"):
        if preferences.get(name) is None:
            preferences.pop(name, None)
    if "tagline" not in preferences and body.description:
        preferences["tagline"] = body.description
    if body.googleMapsUrl:
        try:
            url = urlsplit(body.googleMapsUrl)
            valid = url.scheme == "https" and url.hostname and not url.username and not url.password
        except ValueError:
            valid = False
        if not valid:
            raise AuthError(400, "Invalid map URL")
    result = await flow.activate(body.token, body.coachingFeeMode, preferences)
    audit("activation")
    return result


@router.post("/api/onboarding/resend-setup-link")
async def resend(
    request: Request, body: Contact, auth: AuthDep, flow: IdentityDep
) -> dict[str, Any]:
    limit(request, auth, "resend_invite")
    await flow.resend_invite(body.phone)
    return {"success": True, "message": "If eligible, an account setup link will be sent."}
