"""Purpose-bound local OTP and invite flows; delivery is an injected fixture sink."""

import hmac
import json
import re
import secrets
from collections.abc import Callable
from datetime import timedelta
from typing import Any
from uuid import uuid4

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .auth import ACCOUNT, Actor, Auth, AuthError, active_account, execute, first, now, rows
from .learner_sessions import lock_learner_session
from .policies import current_student

OtpSink = Callable[[str, str, str], None]
OTP_MESSAGE = "If eligible, a verification code will be sent."
BAD_PROOF = "Invalid or expired verification"
PHONE = re.compile(r"[0-9]{10}\Z")
EMAIL = re.compile(r"[^@\s]{1,80}@[^@\s]{1,100}\.[^@\s]{1,20}\Z")


def phone(value: str) -> str:
    v = re.sub(r"[ +()\-]", "", value)
    if len(v) == 12 and v.startswith("91"):
        v = v[2:]
    if not PHONE.fullmatch(v):
        raise AuthError(400, "Invalid phone number")
    return v


def contact(value: str) -> str:
    clean = value.strip()
    return clean.lower() if EMAIL.fullmatch(clean) else phone(clean)


class Identity:
    def __init__(
        self,
        auth: Auth,
        sink: OtpSink | None,
        *,
        durable_otp: bool = False,
        learner_sessions_enabled: bool = False,
    ) -> None:
        self.auth = auth
        self.sink = sink
        self.durable_otp = durable_otp
        self.learner_sessions_enabled = learner_sessions_enabled

    def require_learner_issuer(self) -> None:
        if self.learner_sessions_enabled:
            raise AuthError(503, "Learner sign-in is served by Express")

    def mac(self, value: str) -> str:
        return hmac.digest(self.auth.key.encode(), value.encode(), "sha256").hex()

    def identifier(self, purpose: str, subject: str) -> str:
        return f"m2:{purpose}:" + self.mac(f"identity\x00{purpose}\x00{subject}")

    def require_sink(self) -> None:
        if self.sink is None:
            raise AuthError(503, "Fixture delivery is unavailable")

    async def start(self, purpose: str, subject: str, recipient: str) -> None:
        self.require_sink()
        assert self.sink is not None
        ident = self.identifier(purpose, subject)
        number = secrets.randbelow(1_000_000)
        code = f"{number:06d}"
        alternate = (
            f"{(number + 1 + secrets.randbelow(999_999)) % 1_000_000:06d}"
            if self.durable_otp
            else code
        )
        code_hash = self.mac(f"{ident}:{code}")
        alternate_hash = self.mac(f"{ident}:{alternate}")
        at = now()
        async with self.auth.sessions.transaction() as db:
            stored = await first(
                db,
                """
                INSERT INTO public."OtpToken" (id, identifier, otp, "expiresAt", "createdAt", verified)
                VALUES (:id,:identifier,:hash,:expires,:at,false)
                ON CONFLICT (identifier) DO UPDATE SET
                    otp=CASE WHEN "OtpToken".otp=EXCLUDED.otp
                             THEN :alternate_hash ELSE EXCLUDED.otp END,
                    "expiresAt"=EXCLUDED."expiresAt","createdAt"=EXCLUDED."createdAt",verified=false
                WHERE "OtpToken"."createdAt"<:cutoff RETURNING id, otp, "createdAt"
                """,
                id=str(uuid4()),
                identifier=ident,
                hash=code_hash,
                alternate_hash=alternate_hash,
                expires=at + timedelta(minutes=5),
                at=at,
                cutoff=at - timedelta(seconds=30),
            )
        if stored:
            try:
                sent = alternate if stored["otp"] == alternate_hash else code
                self.sink(purpose, recipient, sent)
            except Exception:
                async with self.auth.sessions.transaction() as db:
                    await execute(
                        db,
                        'DELETE FROM public."OtpToken" WHERE id=:id AND otp=:hash AND "createdAt"=:created',
                        id=stored["id"],
                        hash=stored["otp"],
                        created=stored["createdAt"],
                    )
                raise AuthError(503, "Fixture delivery is unavailable") from None

    async def consume_otp(self, db: AsyncSession, purpose: str, subject: str, code: str) -> None:
        ident = self.identifier(purpose, subject)
        if not self.durable_otp:
            self.auth.limiter.check("otp_subject", ident, 6, 300)
        # Keep the spent fixture challenge through the resend cooldown. Concurrent
        # verification updates it once, in the transaction that issues the credential.
        consume = (
            'UPDATE public."OtpToken" SET verified=true WHERE NOT verified'
            if self.durable_otp
            else 'DELETE FROM public."OtpToken" WHERE true'
        )
        consumed = await first(
            db,
            consume + ' AND identifier=:identifier AND otp=:hash AND "expiresAt">:at RETURNING id',
            identifier=ident,
            hash=self.mac(f"{ident}:{code}"),
            at=now(),
        )
        if not consumed:
            raise AuthError(400, BAD_PROOF)

    async def proof(
        self, db: AsyncSession, purpose: str, claims: dict[str, Any], lifetime: int
    ) -> str:
        jti = secrets.token_hex(20)
        token = self.auth.issue(claims | {"purpose": purpose, "jti": jti}, lifetime)
        at = now()
        await execute(
            db,
            """
            INSERT INTO public."OtpToken" (id,identifier,otp,"expiresAt","createdAt")
            VALUES (:id,:identifier,:hash,:expires,:at)
            """,
            id=str(uuid4()),
            identifier=self.identifier(purpose, jti),
            hash=self.mac(token),
            expires=at + timedelta(seconds=lifetime),
            at=at,
        )
        return token

    def proof_claims(self, token: str, purpose: str, seconds: int) -> dict[str, Any]:
        try:
            claims = self.auth.claims(token, seconds)
            if claims.get("purpose") != purpose or not isinstance(claims.get("jti"), str):
                raise ValueError
            return claims
        except (AuthError, ValueError):
            raise AuthError(401, BAD_PROOF) from None

    async def consume_proof(self, db: AsyncSession, token: str, claims: dict[str, Any]) -> None:
        consumed = await first(
            db,
            """
            DELETE FROM public."OtpToken" WHERE identifier=:key AND otp=:hash AND "expiresAt">:at
            RETURNING id
            """,
            key=self.identifier(claims["purpose"], claims["jti"]),
            hash=self.mac(token),
            at=now(),
        )
        if not consumed:
            raise AuthError(401, BAD_PROOF)

    async def staff_contacts(self, db: AsyncSession, recipient: str) -> list[dict[str, Any]]:
        # Nonprivileged staff may authenticate only through an institute-bound contact.
        return await rows(
            db,
            ACCOUNT
            + """
            WHERE a.role IN ('INSTITUTE_ADMIN','TEACHER') AND i.status='ACTIVE'
            AND (lower(i.email)=:contact OR i."phoneNumber" IN (:contact,:prefixed,:local))
            AND (a.role='INSTITUTE_ADMIN' OR lower(a.username)=:contact)
            ORDER BY a.id LIMIT 21
            """,
            contact=recipient,
            prefixed=f"+91{recipient}",
            local=f"91{recipient}",
        )

    async def staff_start(self, value: str) -> None:
        self.require_sink()
        recipient = contact(value)
        async with self.auth.sessions.session() as db:
            eligible = await self.staff_contacts(db, recipient)
        if eligible:
            await self.start("staff_login", recipient, recipient)

    async def staff_verify(self, value: str, code: str) -> dict[str, Any]:
        recipient = contact(value)
        async with self.auth.sessions.transaction() as db:
            await self.consume_otp(db, "staff_login", recipient, code)
            candidates = await self.staff_contacts(db, recipient)
            if not candidates or len(candidates) > 20:
                raise AuthError(400, BAD_PROOF)
            if len(candidates) > 1:
                accounts = [
                    {
                        "adminId": r["id"],
                        "instituteName": r["instituteName"],
                        "teacherName": r["teacherName"] or r["username"],
                        "role": r["role"],
                        "status": r["status"],
                    }
                    for r in candidates
                ]
                token = await self.proof(
                    db,
                    "staff_selection",
                    {
                        "contact": recipient,
                        "accounts": [r["id"] for r in candidates],
                    },
                    300,
                )
                return {
                    "success": True,
                    "multipleAccounts": True,
                    "tempAuthToken": token,
                    "accounts": accounts,
                    "message": "Multiple accounts found. Please select one.",
                }
            row = active_account(await self.auth._account(db, candidates[0]["id"], lock=True))
            if row["id"] not in {r["id"] for r in await self.staff_contacts(db, recipient)}:
                raise AuthError(403, "Forbidden", bearer=True)
            return self.auth.login_response(row, await self.auth.new_pair(db, row))

    async def staff_select(self, admin: str, token: str) -> dict[str, Any]:
        claims = self.proof_claims(token, "staff_selection", 300)
        async with self.auth.sessions.transaction() as db:
            row = active_account(await self.auth._account(db, admin, lock=True))
            eligible = {r["id"] for r in await self.staff_contacts(db, claims["contact"])}
            if admin not in claims["accounts"] or admin not in eligible:
                raise AuthError(403, "Forbidden", bearer=True)
            await self.consume_proof(db, token, claims)
            return self.auth.login_response(row, await self.auth.new_pair(db, row))

    async def student_contacts(
        self,
        db: AsyncSession,
        slug: str,
        recipient: str,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        institute = await first(
            db,
            "SELECT id,name FROM public.\"Institute\" WHERE slug=:slug AND status='ACTIVE'",
            slug=slug.lower(),
        )
        if institute is None:
            return None, []
        candidates = await rows(
            db,
            """
            SELECT DISTINCT s.id,s.name,s."humanId" FROM public."Student" s
            JOIN public."Enrollment" e ON e."studentId"=s.id AND e."instituteId"=s."instituteId"
            JOIN public."Batch" b ON b.id=e."batchId" AND b."instituteId"=s."instituteId"
            WHERE s."instituteId"=:tenant AND s.status='ACTIVE'
            AND s."parentWhatsapp" IN (:contact,:prefixed,:local)
            AND e.status='ACTIVE' AND e."startedAt"<=:at AND (e."endedAt" IS NULL OR e."endedAt">:at)
            ORDER BY s.id LIMIT 21
            """,
            tenant=institute["id"],
            contact=recipient,
            prefixed=f"+91{recipient}",
            local=f"91{recipient}",
            at=now(),
        )
        return institute, candidates

    async def student_start(self, slug: str, value: str) -> None:
        self.require_learner_issuer()
        self.require_sink()
        recipient = phone(value)
        async with self.auth.sessions.session() as db:
            institute, candidates = await self.student_contacts(db, slug, recipient)
        if institute and candidates:
            await self.start("student_login", f"{institute['id']}:{recipient}", recipient)

    async def student_result(
        self,
        db: AsyncSession,
        institute: dict[str, Any],
        candidate: dict[str, Any],
    ) -> dict[str, Any]:
        self.require_learner_issuer()
        active = await current_student(db, candidate["id"], institute["id"])
        if not active:
            raise AuthError(403, "Forbidden", bearer=True)
        payload = {
            "studentId": candidate["id"],
            "instituteId": institute["id"],
            "role": "STUDENT",
            "sessionPurpose": "STUDENT_PORTAL",
            "tokenUse": "student",
        }
        return {
            "success": True,
            "token": self.auth.issue(payload, 3600),
            "student": {
                "id": candidate["id"],
                "name": candidate["name"],
                "humanId": candidate["humanId"],
                "instituteName": institute["name"],
                "batchName": active[0]["batchName"],
                "activeBatchNames": [row["batchName"] for row in active],
            },
        }

    async def student_verify(self, slug: str, value: str, code: str) -> dict[str, Any]:
        self.require_learner_issuer()
        recipient = phone(value)
        async with self.auth.sessions.transaction() as db:
            institute, candidates = await self.student_contacts(db, slug, recipient)
            if not institute or not candidates or len(candidates) > 20:
                raise AuthError(400, BAD_PROOF)
            await self.consume_otp(db, "student_login", f"{institute['id']}:{recipient}", code)
            if len(candidates) == 1:
                return await self.student_result(db, institute, candidates[0])
            token = await self.proof(
                db,
                "STUDENT_ACCOUNT_SELECTION",
                {
                    "instituteId": institute["id"],
                    "slug": slug,
                    "recipient": recipient,
                    "studentIds": [r["id"] for r in candidates],
                },
                300,
            )
            accounts = []
            for candidate in candidates:
                active = await current_student(db, candidate["id"], institute["id"])
                if active:
                    accounts.append(
                        candidate | {"activeBatchNames": [row["batchName"] for row in active]}
                    )
            return {
                "success": True,
                "multipleAccounts": True,
                "selectionToken": token,
                "students": accounts,
            }

    async def student_select(self, student_id: str, token: str) -> dict[str, Any]:
        self.require_learner_issuer()
        claims = self.proof_claims(token, "STUDENT_ACCOUNT_SELECTION", 300)
        async with self.auth.sessions.transaction() as db:
            institute, candidates = await self.student_contacts(
                db, claims["slug"], claims["recipient"]
            )
            candidate = next((row for row in candidates if row["id"] == student_id), None)
            if (
                not institute
                or institute["id"] != claims["instituteId"]
                or not candidate
                or student_id not in claims["studentIds"]
            ):
                raise AuthError(403, "Forbidden", bearer=True)
            await self.consume_proof(db, token, claims)
            return await self.student_result(db, institute, candidate)

    async def student_actor(self, db: AsyncSession, token: str) -> Actor:
        c = self.auth.claims(token, 3600 if self.learner_sessions_enabled else 30 * 86400)
        if (
            c.get("tokenUse", "student") != "student"
            or c.get("role") != "STUDENT"
            or c.get("sessionPurpose") != "STUDENT_PORTAL"
            or "purpose" in c
            or "kind" in c
            or not isinstance(c.get("studentId"), str)
            or not isinstance(c.get("instituteId"), str)
            or not await current_student(db, c["studentId"], c["instituteId"])
        ):
            raise AuthError(403, "Forbidden", bearer=True)
        if self.learner_sessions_enabled:
            await lock_learner_session(db, c)
        return Actor(c["studentId"], "STUDENT", c["instituteId"])

    async def signup_verify(self, value: str, code: str) -> str:
        recipient = phone(value)
        async with self.auth.sessions.transaction() as db:
            await self.consume_otp(db, "signup_otp", recipient, code)
            return await self.proof(db, "SIGNUP", {"phone": recipient}, 300)

    async def signup(
        self, value: str, token: str, name: str, teacher: str, email: str
    ) -> dict[str, Any]:
        recipient = phone(value)
        if email and not EMAIL.fullmatch(email):
            raise AuthError(400, "Invalid email address")
        if not name.strip() or not teacher.strip():
            raise AuthError(400, "Invalid account name")
        claims = self.proof_claims(token, "SIGNUP", 300)
        if claims.get("phone") != recipient:
            raise AuthError(401, BAD_PROOF)
        hashed = await self.auth.hash_password(secrets.token_urlsafe(32))
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:60] or "institute"
        inst, admin = str(uuid4()), str(uuid4())
        try:
            async with self.auth.sessions.transaction() as db:
                await self.consume_proof(db, token, claims)
                username = f"mobile_{recipient}"
                if await first(
                    db,
                    """
                    SELECT id FROM public."Institute" WHERE :phone IN ("phoneNumber","claimedPhone","publicPhone","whatsappPhone")
                    OR (:email<>'' AND lower(email)=:email) LIMIT 1
                    """,
                    phone=recipient,
                    email=email.lower(),
                ):
                    raise AuthError(409, "Account already exists")
                await execute(
                    db,
                    """
                    INSERT INTO public."Institute" (id,name,slug,email,"phoneNumber","teacherName",plan,"updatedAt")
                    VALUES (:id,:name,:slug,:email,:phone,:teacher,'BASIC',:at)
                    """,
                    id=inst,
                    name=name.strip(),
                    slug=f"{slug}-{inst[:8]}",
                    email=email.lower() or None,
                    phone=recipient,
                    teacher=teacher.strip(),
                    at=now(),
                )
                await execute(
                    db,
                    """
                    INSERT INTO public."Admin" (id,username,password,"instituteId",role)
                    VALUES (:id,:username,:hash,:tenant,'INSTITUTE_ADMIN')
                    """,
                    id=admin,
                    username=username,
                    hash=hashed,
                    tenant=inst,
                )
                row = active_account(await self.auth._account(db, admin))
                return self.auth.login_response(row, await self.auth.new_pair(db, row))
        except IntegrityError:
            raise AuthError(409, "Account already exists") from None

    async def invite(
        self, db: AsyncSession, token: str, *, consume: bool = False
    ) -> dict[str, Any]:
        if not re.fullmatch(r"[0-9a-f]{48,128}", token):
            raise AuthError(404, "Invalid token")
        if consume:
            query = """
                UPDATE public."InviteToken" SET "isUsed"=true
                WHERE token=:token AND NOT "isUsed" AND "expiresAt">:at AND "enrollmentIntent" IS NULL
                RETURNING "instituteId"
                """
        else:
            query = """
                SELECT "instituteId" FROM public."InviteToken"
                WHERE token=:token AND NOT "isUsed" AND "expiresAt">:at AND "enrollmentIntent" IS NULL
                """
        ref = await first(db, query, token=token, at=now())
        if not ref:
            raise AuthError(404, "Invalid token")
        info = await first(
            db,
            """
            SELECT id,name AS "instituteName","teacherName","phoneNumber",email,plan,config,
                "coachingFeeModeSelectedAt","coachingFeeMode",
                "billingCycle",city,area,"subjectsOffered","googleMapsUrl","isPubliclyListed"
            FROM public."Institute" WHERE id=:id AND status='ACTIVE'
            """,
            id=ref["instituteId"],
        )
        if info is None:
            raise AuthError(404, "Invalid token")
        return info

    async def resend_invite(self, value: str) -> None:
        self.require_sink()
        recipient = phone(value)
        key = self.identifier("resend", recipient)
        self.auth.limiter.check("invite_resend", key, 2, 3600)
        at = now()
        async with self.auth.sessions.transaction() as db:
            await execute(db, "SELECT pg_advisory_xact_lock(hashtext(:key)::bigint)", key=key)
            candidates = await rows(
                db,
                """
                SELECT i.id FROM public."Institute" i
                WHERE i.status='ACTIVE' AND i."phoneNumber" IN (:phone,:prefixed,:national)
                AND NOT EXISTS (SELECT 1 FROM public."Admin" a WHERE a."instituteId"=i.id)
                LIMIT 2
                """,
                phone=recipient,
                prefixed=f"+91{recipient}",
                national=f"91{recipient}",
            )
            if len(candidates) != 1:
                return
            inst = candidates[0]["id"]
            available = await first(
                db,
                """
                SELECT token FROM public."InviteToken" WHERE "instituteId"=:tenant
                AND "enrollmentIntent" IS NULL AND NOT "isUsed" AND "expiresAt">:at
                ORDER BY "expiresAt" DESC LIMIT 1
                """,
                tenant=inst,
                at=at,
            )
            token = available["token"] if available else secrets.token_hex(24)
            if not available:
                await execute(
                    db,
                    """
                    INSERT INTO public."InviteToken" (id,token,"instituteId","expiresAt")
                    VALUES (:id,:token,:tenant,:expires)
                    """,
                    id=str(uuid4()),
                    token=token,
                    tenant=inst,
                    expires=at + timedelta(minutes=15),
                )
        assert self.sink is not None
        try:
            self.sink("setup_invite", recipient, token)
        except Exception:
            raise AuthError(503, "Fixture delivery is unavailable") from None

    async def activate(self, token: str, mode: str, preferences: dict[str, Any]) -> dict[str, Any]:
        hashed = await self.auth.hash_password(secrets.token_urlsafe(32))
        try:
            async with self.auth.sessions.transaction() as db:
                info = await self.invite(db, token, consume=True)
                inst = info["id"]
                if info["coachingFeeModeSelectedAt"] and info["coachingFeeMode"] != mode:
                    raise AuthError(409, "Coaching fee mode has already been selected")
                if await first(
                    db, 'SELECT id FROM public."Admin" WHERE "instituteId"=:id LIMIT 1', id=inst
                ):
                    raise AuthError(409, "Account already exists")
                updated = await first(
                    db,
                    """
                    UPDATE public."Institute" SET "coachingFeeMode"=CAST(:mode AS public."CoachingFeeMode"),
                    "coachingFeeModeSelectedAt"=:at,"updatedAt"=:at
                    WHERE id=:id AND status='ACTIVE' AND "coachingFeeModeSelectedAt" IS NULL RETURNING id
                    """,
                    mode=mode,
                    at=now(),
                    id=inst,
                )
                if updated is None:
                    raise AuthError(409, "Account setup already selected")
                settings = info["config"].copy() if isinstance(info["config"], dict) else {}
                for field, key in (
                    ("subjectsOffered", "subjects"),
                    ("allowedClasses", "allowedClasses"),
                    ("requiresGrades", "requiresGrades"),
                ):
                    if field in preferences:
                        settings[key] = preferences[field]
                await execute(
                    db,
                    """
                    UPDATE public."Institute" SET config=CAST(:config AS jsonb),
                        "subjectsOffered"=CAST(:subjects AS jsonb),
                        city=:city,area=:area,"googleMapsUrl"=:maps,tagline=COALESCE(:tagline,tagline),
                        "isPubliclyListed"=:public
                    WHERE id=:tenant
                    """,
                    config=json.dumps(settings),
                    subjects=json.dumps(
                        preferences.get("subjectsOffered", info["subjectsOffered"])
                    ),
                    city=preferences.get("city", info["city"]),
                    area=preferences.get("area", info["area"]),
                    maps=preferences.get("googleMapsUrl", info["googleMapsUrl"]),
                    tagline=preferences.get("tagline"),
                    public=preferences.get("isPubliclyListed", info["isPubliclyListed"]),
                    tenant=inst,
                )
                admin = str(uuid4())
                await execute(
                    db,
                    """
                    INSERT INTO public."Admin" (id,username,password,"instituteId",role)
                    VALUES (:id,:name,:hash,:tenant,'INSTITUTE_ADMIN')
                    """,
                    id=admin,
                    name=info["phoneNumber"] or info["email"] or f"institute_{inst}",
                    hash=hashed,
                    tenant=inst,
                )
                row = active_account(await self.auth._account(db, admin))
                return self.auth.login_response(row, await self.auth.new_pair(db, row)) | {
                    "message": "Account setup complete!"
                }
        except IntegrityError:
            raise AuthError(409, "Account already exists") from None
