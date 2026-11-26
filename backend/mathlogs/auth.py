"""Isolated staff authentication and live account/session authorization."""

import asyncio
import hashlib
import hmac
import json
import logging
import re
import secrets
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from time import monotonic
from typing import Any
from uuid import UUID, uuid4

import bcrypt
import jwt
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from .contracts import iso_milliseconds
from .database import Sessions

STAFF = frozenset({"INSTITUTE_ADMIN", "TEACHER", "SUPER_ADMIN"})
REFRESH_PATTERN = re.compile(r"[0-9a-f]{80}\Z")
HASH_PATTERN = re.compile(r"\$2[aby]\$(0[4-9]|1[0-4])\$[./A-Za-z0-9]{53}\Z")
# Public dummy bcrypt value used only to equalize unknown-user verification work.
DUMMY_HASH = b"$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy"
LOGIN_ERROR = "Invalid credentials"
SUSPENDED = "Your institute account has been suspended."
ACCOUNT = """
SELECT a.id, a.username, a."passwordVersion", a.role, a."instituteId",
       i.status, i."suspensionReason", i.name AS "instituteName", i."teacherName",
       i.email, i."phoneNumber", i.plan, i.config, i."planStartDate", i."planExpiryDate",
       i."trialEndsAt", i."includedQuizCredits", i."lifetimeQuizCredits",
       i."includedQuizCreditsExpireAt", i."quizCreditsRenewAt"
FROM public."Admin" a LEFT JOIN public."Institute" i ON i.id = a."instituteId"
"""
logger = logging.getLogger("mathlogs.auth")


class AuthError(Exception):
    def __init__(self, status: int, message: str, *, bearer: bool = False) -> None:
        super().__init__(message)
        self.status = status
        self.message = message
        self.bearer = bearer


@dataclass(frozen=True)
class Actor:
    id: str
    role: str
    institute_id: str | None
    session_id: str | None = None


def now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def audit(event: str) -> None:
    logger.info(json.dumps({"event": "auth", "outcome": event}))


def utf8(password: str) -> bytes:
    return password.encode("utf-8", errors="strict")


def verify_password(password: str, stored: str) -> bool:
    try:
        valid_hash = HASH_PATTERN.fullmatch(stored) is not None
        matches = bcrypt.checkpw(utf8(password)[:72], stored.encode() if valid_hash else DUMMY_HASH)
        return valid_hash and matches
    except (ValueError, UnicodeError):
        return False


def password_hash(password: str) -> str:
    try:
        raw = utf8(password)
    except UnicodeError:
        raise AuthError(400, "Invalid password") from None
    if not 6 <= len(password) or len(raw) > 72:
        raise AuthError(
            400, "New password must have at least 6 characters and at most 72 UTF-8 bytes"
        )
    return bcrypt.hashpw(raw, bcrypt.gensalt(rounds=10)).decode()


def refresh_digest(token: str) -> str:
    if REFRESH_PATTERN.fullmatch(token) is None:
        raise AuthError(401, "Invalid refresh token")
    return "m2$" + hashlib.sha256(token.encode("ascii")).hexdigest()


def active_account(row: dict[str, Any] | None) -> dict[str, Any]:
    if row is None or row["role"] not in STAFF:
        raise AuthError(403, "Forbidden", bearer=True)
    if row["role"] == "SUPER_ADMIN":
        if row["instituteId"] is not None:
            raise AuthError(403, "Forbidden", bearer=True)
        return row
    if row["instituteId"] is None or row["status"] != "ACTIVE":
        raise AuthError(
            403, SUSPENDED if row["status"] == "SUSPENDED" else "Forbidden", bearer=True
        )
    return row


async def rows(db: AsyncSession, query: str, **params: object) -> list[dict[str, Any]]:
    return [dict(row) for row in (await db.execute(text(query), params)).mappings()]


async def first(db: AsyncSession, query: str, **params: object) -> dict[str, Any] | None:
    row = (await db.execute(text(query), params)).mappings().first()
    return dict(row) if row is not None else None


async def execute(db: AsyncSession, query: str, **params: object) -> None:
    await db.execute(text(query), params)


def date(value: datetime | None) -> str | None:
    return iso_milliseconds(value) if value is not None else None


def quiz_flags(row: dict[str, Any]) -> tuple[bool, bool]:
    at = now()
    paid = row["planExpiryDate"] is None or row["planExpiryDate"] >= at
    trial = row["trialEndsAt"] is not None and row["trialEndsAt"] >= at
    return bool((paid or trial) and row["plan"] == "QUIZ"), bool(
        (paid or trial) and row["plan"] in {"PRO", "ENTERPRISE"}
    )


class Limiter:
    def __init__(self) -> None:
        self._hits: OrderedDict[tuple[str, str], tuple[float, int]] = OrderedDict()

    def check(self, bucket: str, identity: str, limit: int, seconds: int) -> None:
        at = monotonic()
        key = bucket, identity
        since, count = self._hits.pop(key, (at, 0))
        if at - since >= seconds:
            since, count = at, 0
        self._hits[key] = since, count + 1
        while len(self._hits) > 4096:
            self._hits.popitem(last=False)
        if count >= limit:
            raise AuthError(429, "Too many requests")


class Auth:
    def __init__(self, sessions: Sessions, key: str) -> None:
        self.sessions = sessions
        self.key = key
        self.hash_workers = asyncio.Semaphore(3)
        self.limiter = Limiter()

    async def check_password(self, password: str, stored: str) -> bool:
        async with self.hash_workers:
            loop = asyncio.get_running_loop()
            task = loop.run_in_executor(None, verify_password, password, stored)
            try:
                return await asyncio.shield(task)
            except asyncio.CancelledError:
                await task
                raise

    async def hash_password(self, password: str) -> str:
        async with self.hash_workers:
            loop = asyncio.get_running_loop()
            task = loop.run_in_executor(None, password_hash, password)
            try:
                return await asyncio.shield(task)
            except asyncio.CancelledError:
                await task
                raise

    def issue(self, payload: dict[str, Any], lifetime: int) -> str:
        issued = int(datetime.now(UTC).timestamp())
        return jwt.encode(
            payload | {"iat": issued, "exp": issued + lifetime}, self.key, algorithm="HS256"
        )

    def claims(self, token: str, max_lifetime: int) -> dict[str, Any]:
        try:
            if len(token) > 4096:
                raise ValueError
            c = jwt.decode(
                token, self.key, algorithms=["HS256"], options={"require": ["iat", "exp"]}
            )
            if type(c["iat"]) is not int or type(c["exp"]) is not int:
                raise ValueError
            if not 0 < c["exp"] - c["iat"] <= max_lifetime:
                raise ValueError
            return c
        except (jwt.InvalidTokenError, ValueError, TypeError, OverflowError):
            raise AuthError(403, "Forbidden", bearer=True) from None

    async def _account(
        self, db: AsyncSession, admin_id: str, *, lock: bool = False
    ) -> dict[str, Any] | None:
        if lock:
            if not await first(
                db, 'SELECT id FROM public."Admin" WHERE id=:id FOR UPDATE', id=admin_id
            ):
                return None
        return await first(db, ACCOUNT + "WHERE a.id=:id", id=admin_id)

    async def _session(self, db: AsyncSession, admin_id: str, session_id: str) -> dict[str, Any]:
        row = await first(
            db,
            """
            SELECT id, "expiresAt" FROM public."AdminSession"
            WHERE id=:sid AND "adminId"=:id AND "revokedAt" IS NULL AND "expiresAt">:at
            """,
            id=admin_id,
            sid=session_id,
            at=now(),
        )
        if row is None:
            raise AuthError(403, "Forbidden", bearer=True)
        return row

    async def staff_token(
        self, db: AsyncSession, token: str, *, lock: bool = False
    ) -> tuple[Actor, dict[str, Any]]:
        c = self.claims(token, 3600)
        if (
            c.get("tokenUse", "staff") != "staff"
            or any(k in c for k in ("kind", "purpose", "sessionPurpose", "studentId"))
            or not isinstance(c.get("id"), str)
            or not isinstance(c.get("sessionId"), str)
            or type(c.get("passwordVersion")) is not int
        ):
            raise AuthError(403, "Forbidden", bearer=True)
        row = active_account(await self._account(db, c["id"], lock=lock))
        if (
            any(row[k] != c.get(k) for k in ("role", "instituteId", "passwordVersion"))
            or "instituteId" not in c
        ):
            raise AuthError(403, "Forbidden", bearer=True)
        await self._session(db, row["id"], c["sessionId"])
        return Actor(row["id"], row["role"], row["instituteId"], c["sessionId"]), row

    def refresh_id(self, token: str, row: dict[str, Any], sid: str) -> str:
        # The existing text ID binds the credential to the issuing account state.
        # An account moved to a different tenant must obtain a new session.
        context = json.dumps(
            [token, sid, row["id"], row["instituteId"], row["role"], row["passwordVersion"]],
            separators=(",", ":"),
        )
        digest = hmac.digest(
            self.key.encode(), ("mathlogs-refresh-v1:" + context).encode(), "sha256"
        )
        return str(UUID(bytes=digest[:16], version=4))

    async def new_pair(
        self, db: AsyncSession, row: dict[str, Any], session: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        at = now()
        if session is None:
            sid = str(uuid4())
            expiry = at + timedelta(days=30)
            await execute(
                db,
                'INSERT INTO public."AdminSession" (id,"adminId","expiresAt") VALUES (:sid,:id,:expiry)',
                sid=sid,
                id=row["id"],
                expiry=expiry,
            )
        else:
            sid, expiry = session["id"], session["expiresAt"]
            await execute(
                db,
                'UPDATE public."AdminSession" SET "lastSeenAt"=:at WHERE id=:sid',
                at=at,
                sid=sid,
            )
        refresh = secrets.token_hex(40)
        await execute(
            db,
            """
            INSERT INTO public."RefreshToken" (id,token,"adminId","sessionId","expiresAt")
            VALUES (:id,:token,:admin,:sid,:expiry)
            """,
            id=self.refresh_id(refresh, row, sid),
            token=refresh_digest(refresh),
            admin=row["id"],
            sid=sid,
            expiry=expiry,
        )
        token = self.issue(
            {k: row[k] for k in ("id", "username", "passwordVersion", "instituteId", "role")}
            | {"sessionId": sid, "tokenUse": "staff"},
            3600,
        )
        return {"success": True, "token": token, "refreshToken": refresh}

    def login_response(self, row: dict[str, Any], pair: dict[str, Any]) -> dict[str, Any]:
        quiz, enterprise = quiz_flags(row)
        active = quiz or enterprise
        until = row["includedQuizCreditsExpireAt"]
        included = (
            (row["includedQuizCredits"] or 0) if active and (until is None or until >= now()) else 0
        )
        lifetime = (row["lifetimeQuizCredits"] or 0) if active else 0
        return pair | {
            "adminId": row["id"],
            "role": row["role"],
            "isQuizOnly": quiz,
            "isPageOnly": not active,
            "quizCredits": included + lifetime,
            "includedQuizCredits": included,
            "lifetimeQuizCredits": lifetime,
            "includedQuizCreditsExpireAt": date(until),
            "quizCreditsRenewAt": date(row["quizCreditsRenewAt"]),
            "message": "Login successful",
        }

    async def login(self, username: str, password: str) -> dict[str, Any]:
        async with self.sessions.session() as db:
            candidates = await rows(
                db,
                """
                SELECT a.id,a.password FROM public."Admin" a
                LEFT JOIN public."Institute" i ON i.id=a."instituteId"
                WHERE a.username=:username OR i.email=:username OR i."phoneNumber"=:username
                ORDER BY (a.username=:username) DESC,a.id LIMIT 2
                """,
                username=username,
            )
            exact = (
                await first(db, 'SELECT id FROM public."Admin" WHERE username=:name', name=username)
                if len(candidates) > 1
                else None
            )
        candidate = candidates[0] if candidates and (len(candidates) == 1 or exact) else None
        matched = await self.check_password(
            password, candidate["password"] if candidate else DUMMY_HASH.decode()
        )
        if candidate is None or not matched:
            raise AuthError(401, LOGIN_ERROR)
        async with self.sessions.transaction() as db:
            row = active_account(await self._account(db, candidate["id"], lock=True))
            checked = await first(
                db, 'SELECT password FROM public."Admin" WHERE id=:id', id=candidate["id"]
            )
            if checked is None or checked["password"] != candidate["password"]:
                raise AuthError(401, LOGIN_ERROR)
            return self.login_response(row, await self.new_pair(db, row))

    async def rotate(self, token: str) -> dict[str, Any]:
        digest = refresh_digest(token)
        invalid = AuthError(401, "Invalid refresh token")
        async with self.sessions.transaction() as db:
            ref = await first(
                db,
                'SELECT id,"adminId","sessionId" FROM public."RefreshToken" WHERE token=:token',
                token=digest,
            )
            if ref is None or not ref["sessionId"]:
                raise invalid
            row = active_account(await self._account(db, ref["adminId"], lock=True))
            if not hmac.compare_digest(ref["id"], self.refresh_id(token, row, ref["sessionId"])):
                raise invalid
            try:
                session = await self._session(db, row["id"], ref["sessionId"])
            except AuthError:
                raise invalid from None
            consumed = await first(
                db,
                """
                DELETE FROM public."RefreshToken" WHERE token=:token AND "adminId"=:admin
                AND "sessionId"=:sid AND "expiresAt">:at RETURNING id
                """,
                token=digest,
                admin=row["id"],
                sid=session["id"],
                at=now(),
            )
            if consumed is None:
                raise invalid
            return await self.new_pair(db, row, session)

    async def logout(self, access: str, refresh: str) -> None:
        async with self.sessions.transaction() as db:
            actor, _ = await self.staff_token(db, access, lock=True)
            ref = await first(
                db,
                """
                SELECT id FROM public."RefreshToken"
                WHERE token=:token AND "adminId"=:id AND "sessionId"=:sid AND "expiresAt">:at
                """,
                token=refresh_digest(refresh),
                id=actor.id,
                sid=actor.session_id,
                at=now(),
            )
            if ref is None:
                raise AuthError(401, "Invalid refresh token")
            await execute(
                db,
                'UPDATE public."AdminSession" SET "revokedAt"=:at WHERE id=:sid',
                at=now(),
                sid=actor.session_id,
            )
            await execute(
                db, 'DELETE FROM public."RefreshToken" WHERE "sessionId"=:sid', sid=actor.session_id
            )

    async def change(self, token: str, old: str, new: str) -> dict[str, Any]:
        async with self.sessions.session() as db:
            actor, _ = await self.staff_token(db, token)
            saved = await first(db, 'SELECT password FROM public."Admin" WHERE id=:id', id=actor.id)
        if saved is None or not await self.check_password(old, saved["password"]):
            raise AuthError(401, "Incorrect current password")
        hashed = await self.hash_password(new)
        async with self.sessions.transaction() as db:
            actor, row = await self.staff_token(db, token, lock=True)
            await execute(
                db,
                """
                UPDATE public."Admin" SET password=:pw,"passwordVersion"="passwordVersion"+1 WHERE id=:id
                """,
                pw=hashed,
                id=actor.id,
            )
            await execute(
                db,
                'UPDATE public."AdminSession" SET "revokedAt"=:at WHERE "adminId"=:id AND "revokedAt" IS NULL',
                at=now(),
                id=actor.id,
            )
            await execute(db, 'DELETE FROM public."RefreshToken" WHERE "adminId"=:id', id=actor.id)
            row["passwordVersion"] += 1
            return (await self.new_pair(db, row)) | {"message": "Password changed successfully"}
