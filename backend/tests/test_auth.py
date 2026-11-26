import asyncio
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC

import httpx
import jwt
import psycopg
import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection

from mathlogs.auth import AuthError, now, password_hash, verify_password
from mathlogs.database import Database
from mathlogs.identity import Identity
from mathlogs.main import create_app
from mathlogs.policies import require_super_admin, staff_batch, staff_exam, student_batch, tenant
from mathlogs.settings import Settings
from mathlogs.super_auth import support_actor

KEY = "fixture-only-authentication-test-signing-key"
PASSWORD = "fixture-correct-password"


def enabled(settings: Settings) -> Settings:
    return Settings.model_validate(
        settings.model_dump()
        | {
            "auth_enabled": True,
            "auth_signing_key": SecretStr(KEY),
        }
    )


@asynccontextmanager
async def owner(settings: Settings) -> AsyncIterator[psycopg.AsyncConnection[tuple[object, ...]]]:
    async with await psycopg.AsyncConnection.connect(
        host=str(settings.db_socket),
        port=settings.db_port,
        dbname="mathlogs_m1",
        user="mathlogs_m1_owner",
    ) as db:
        identity = await (
            await db.execute(
                "SELECT current_database(),current_user,inet_server_addr(),"
                "current_setting('mathlogs.m2_auth_isolation_id',true)"
            )
        ).fetchone()
        assert identity == (
            "mathlogs_m1",
            "mathlogs_m1_owner",
            None,
            settings.db_isolation_id.get_secret_value(),
        )
        yield db


async def seed(settings: Settings, prefix: str, *, staff_phone: str | None = None) -> None:
    pwd = password_hash(PASSWORD)
    async with owner(settings) as db:
        for name, slug in (("A", "first"), ("B", "second"), ("C", "invite")):
            await db.execute(
                'INSERT INTO "Institute" (id,name,slug,email,"phoneNumber",plan,"updatedAt") VALUES (%s,%s,%s,%s,%s,\'BASIC\',now())',
                (
                    prefix + name,
                    name,
                    prefix + slug,
                    f"{prefix}{name}@example.invalid",
                    staff_phone if name == "A" else None,
                ),
            )
        for name, tenant_id, role in (
            ("admin", "A", "INSTITUTE_ADMIN"),
            ("teacher", "A", "TEACHER"),
            ("other", "B", "TEACHER"),
            ("root", None, "SUPER_ADMIN"),
        ):
            await db.execute(
                'INSERT INTO "Admin" (id,username,password,"instituteId",role) VALUES (%s,%s,%s,%s,%s)',
                (
                    prefix + name,
                    prefix + name,
                    pwd,
                    prefix + tenant_id if tenant_id else None,
                    role,
                ),
            )
        for name, tenant_id, assigned_teacher in (
            ("own", "A", "teacher"),
            ("foreign", "B", "other"),
            ("ownerless", "A", None),
        ):
            await db.execute(
                'INSERT INTO "Batch" (id,name,"instituteId","teacherId","updatedAt") VALUES (%s,%s,%s,%s,now())',
                (
                    prefix + name,
                    name,
                    prefix + tenant_id,
                    prefix + assigned_teacher if assigned_teacher else None,
                ),
            )
        await db.execute(
            'INSERT INTO "Test" (id,name,subject,date,"maxMarks","instituteId","updatedAt") VALUES (%s,\'fixture\',\'math\',now(),10,%s,now())',
            (prefix + "exam", prefix + "B"),
        )
        for name in ("s1", "s2"):
            await db.execute(
                'INSERT INTO "Student" (id,name,"parentName","parentWhatsapp",status,"instituteId","updatedAt") VALUES (%s,%s,\'fixture\',\'1234567890\',\'ACTIVE\',%s,now())',
                (prefix + name, name, prefix + "A"),
            )
            await db.execute(
                'INSERT INTO "Enrollment" (id,"instituteId","studentId","batchId","startedAt","updatedAt") VALUES (%s,%s,%s,%s,now()-interval \'1 day\',now())',
                (prefix + "e" + name, prefix + "A", prefix + name, prefix + "own"),
            )


async def login(client: httpx.AsyncClient, username: str) -> dict[str, str]:
    response = await client.post(
        "/api/auth/login", json={"username": username, "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert "set-cookie" not in response.headers
    payload: dict[str, str] = response.json()
    return payload


def header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_password_and_configuration(unit_settings: Settings) -> None:
    stored = password_hash("मेरा-गणित🧮")
    assert verify_password("मेरा-गणित🧮", stored)
    assert not verify_password("incorrect", stored)
    assert not verify_password(PASSWORD, "$bad-format")
    with pytest.raises(AuthError):
        password_hash("🧮" * 19)
    with pytest.raises(ValidationError):
        Settings.model_validate(unit_settings.model_dump() | {"auth_enabled": True})
    with pytest.raises(ValidationError):
        Settings.model_validate(
            enabled(unit_settings).model_dump()
            | {
                "environment": "staging",
                "staging_authorized": True,
            }
        )


@pytest.mark.postgres
def test_staff_sessions(pg_settings: Settings, caplog: pytest.LogCaptureFixture) -> None:
    async def scenario() -> None:
        settings = enabled(pg_settings)
        prefix = secrets.token_hex(5)
        await seed(settings, prefix)
        app = create_app(settings)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://fixture"
            ) as client,
        ):
            api = "/api/auth/"
            invalid = await client.post(
                api + "login", json={"username": prefix + "admin", "password": "wrong-password"}
            )
            missing = await client.post(
                api + "login", json={"username": "none", "password": "wrong-password"}
            )
            assert (
                invalid.status_code == missing.status_code == 401 and invalid.text == missing.text
            )
            malformed = await client.post(
                api + "login", json={"username": [], "password": "redact-this-password"}
            )
            assert malformed.status_code == 400 and "redact-this-password" not in malformed.text
            admin = await login(client, prefix + "admin")
            actor = jwt.decode(admin["token"], KEY, algorithms=["HS256"])
            prof = await client.get(api + "me", headers=header(admin["token"]))
            assert prof.status_code == 200 and prof.json()["instituteName"] == "A"
            assert (await client.get(api + "me")).status_code == 401
            assert (await client.get(api + "me", headers=header("malformed"))).text == "Forbidden"
            at = int(now().replace(tzinfo=UTC).timestamp())
            expired = jwt.encode(actor | {"iat": at - 30, "exp": at - 1}, KEY, algorithm="HS256")
            assert (await client.get(api + "me", headers=header(expired))).status_code == 403

            auth = app.state.auth
            original = auth.new_pair

            async def reject(*args: object, **kwargs: object) -> None:
                raise RuntimeError("fixture inserts can fail")

            auth.new_pair = reject
            payload = {"refreshToken": admin["refreshToken"]}
            failed = await client.post(api + "refresh", json=payload)
            assert failed.status_code == 500 and "fixture inserts" not in failed.text
            auth.new_pair = original
            attempts = await asyncio.gather(
                *(client.post(api + "refresh", json=payload) for _ in range(2))
            )
            assert sorted(r.status_code for r in attempts) == [200, 401]
            fresh = next(r.json() for r in attempts if r.is_success)
            assert (await client.post(api + "refresh", json=payload)).status_code == 401
            async with owner(settings) as db:
                stored = await (
                    await db.execute(
                        'SELECT token FROM "RefreshToken" WHERE "adminId"=%s', (prefix + "admin",)
                    )
                ).fetchone()
                assert (
                    stored is not None
                    and str(stored[0]).startswith("m2$")
                    and stored[0] != fresh["refreshToken"]
                )
            other = await login(client, prefix + "admin")
            assert (
                await client.post(
                    api + "logout",
                    headers=header(other["token"]),
                    json={"refreshToken": fresh["refreshToken"]},
                )
            ).status_code == 401
            logout = await client.post(
                api + "logout",
                headers=header(fresh["token"]),
                json={"refreshToken": fresh["refreshToken"]},
            )
            assert logout.status_code == 200
            assert (await client.get(api + "me", headers=header(fresh["token"]))).status_code == 403
            changed = await client.post(
                api + "change-password",
                headers=header(other["token"]),
                json={"currentPassword": PASSWORD, "newPassword": "fixture-new-password"},
            )
            assert changed.status_code == 200
            assert (await client.get(api + "me", headers=header(other["token"]))).status_code == 403
            assert (
                await client.get(api + "me", headers=header(changed.json()["token"]))
            ).status_code == 200
            async with owner(settings) as db:
                await db.execute(
                    "UPDATE \"Institute\" SET status='SUSPENDED' WHERE id=%s", (prefix + "A",)
                )
            assert (
                await client.get(api + "me", headers=header(changed.json()["token"]))
            ).status_code == 403
            assert (
                await client.post(
                    api + "refresh", json={"refreshToken": changed.json()["refreshToken"]}
                )
            ).status_code == 403
            for secret in (
                PASSWORD,
                KEY,
                fresh["token"],
                fresh["refreshToken"],
                "redact-this-password",
            ):
                assert secret not in caplog.text

    asyncio.run(scenario())


@pytest.mark.postgres
def test_current_tenant_roles_and_enrollment(pg_settings: Settings) -> None:
    async def scenario() -> None:
        settings = enabled(pg_settings)
        prefix = secrets.token_hex(5)
        await seed(settings, prefix)
        sent: list[tuple[str, str, str]] = []

        def sink(purpose: str, who: str, code: str) -> None:
            sent.append((purpose, who, code))

        app = create_app(settings, otp_sink=sink)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://fixture"
            ) as client,
        ):
            auth = app.state.auth
            flow: Identity = app.state.identity
            teacher = await login(client, prefix + "teacher")
            admin = await login(client, prefix + "admin")
            root = await login(client, prefix + "root")
            async with auth.sessions.session() as db:
                t, _ = await auth.staff_token(db, teacher["token"])
                a, _ = await auth.staff_token(db, admin["token"])
                r, _ = await auth.staff_token(db, root["token"])
                require_super_admin(r)
                with pytest.raises(AuthError):
                    require_super_admin(t)
                await staff_batch(db, t, prefix + "own")
                await staff_batch(db, a, prefix + "ownerless")
                for batch in ("foreign", "ownerless"):
                    with pytest.raises(AuthError):
                        await staff_batch(db, t, prefix + batch)
                with pytest.raises(AuthError):
                    await staff_exam(db, a, prefix + "exam")
                with pytest.raises(AuthError):
                    tenant(t, prefix + "B")
            start = {"instituteSlug": prefix + "first", "mobileNumber": "1234567890"}
            result = await client.post("/api/student-portal/login", json=start)
            assert result.status_code == 200 and result.json()["student"] is None
            update = {
                "teacherName": "Fixture",
                "instituteName": "Renamed",
                "email": prefix + "A@example.invalid",
            }
            assert (
                await client.patch("/api/auth/me", headers=header(teacher["token"]), json=update)
            ).status_code == 403
            assert (
                await client.patch("/api/auth/me", headers=header(admin["token"]), json=update)
            ).status_code == 200
            otp = sent[-1][2]
            verified = await client.post(
                "/api/student-portal/verify-login-otp", json=start | {"otp": otp}
            )
            assert verified.status_code == 200
            assert (
                await client.post("/api/student-portal/verify-login-otp", json=start | {"otp": otp})
            ).status_code == 400
            assert all(
                isinstance(account["activeBatchNames"], list)
                for account in verified.json()["students"]
            )
            selection = {
                "selectionToken": verified.json()["selectionToken"],
                "studentId": prefix + "s2",
            }
            chosen = await client.post("/api/student-portal/select-account", json=selection)
            assert chosen.status_code == 200, chosen.text
            assert (
                await client.post("/api/student-portal/select-account", json=selection)
            ).status_code == 401
            token = chosen.json()["token"]
            assert (await client.get("/api/auth/me", headers=header(token))).status_code == 403
            async with auth.sessions.session() as db:
                student = await flow.student_actor(db, token)
                await student_batch(db, student, prefix + "own")
                with pytest.raises(AuthError):
                    await student_batch(db, student, prefix + "foreign")
                with pytest.raises(AuthError):
                    await flow.student_actor(db, teacher["token"])
            async with owner(settings) as db:
                await db.execute(
                    "UPDATE \"Enrollment\" SET status='ENDED' WHERE id=%s", (prefix + "es2",)
                )
                await db.execute(
                    'UPDATE "Admin" SET "instituteId"=%s WHERE id=%s',
                    (prefix + "B", prefix + "teacher"),
                )
            async with auth.sessions.session() as db:
                with pytest.raises(AuthError):
                    await flow.student_actor(db, token)
            assert (
                await client.get("/api/auth/me", headers=header(teacher["token"]))
            ).status_code == 403
            assert (
                await client.post(
                    "/api/auth/refresh",
                    json={
                        "refreshToken": teacher["refreshToken"],
                    },
                )
            ).status_code == 401

    asyncio.run(scenario())


@pytest.mark.postgres
def test_signup_invite_and_staff_otp(pg_settings: Settings) -> None:
    async def scenario() -> None:
        settings = enabled(pg_settings)
        prefix = secrets.token_hex(5)
        staff_phone = str(secrets.randbelow(10**9) + 6 * 10**9)
        await seed(settings, prefix, staff_phone=staff_phone)
        sent: dict[str, str] = {}

        def sink(purpose: str, recipient: str, code: str) -> None:
            sent[purpose] = code

        app = create_app(settings, otp_sink=sink)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://fixture"
            ) as client,
        ):
            api = "/api/auth/"
            phone = {"phone": staff_phone}
            assert (await client.post(api + "send-mobile-otp", json=phone)).status_code == 200
            verify = await client.post(
                api + "verify-mobile-otp", json=phone | {"otp": sent["staff_login"]}
            )
            assert verify.status_code == 200, verify.text
            signup_phone = {"phone": str(secrets.randbelow(10**9) + 10**9)}
            assert (
                await client.post(api + "send-signup-otp", json=signup_phone)
            ).status_code == 200
            if sent["staff_login"] != sent["signup_otp"]:
                assert (
                    await client.post(
                        api + "verify-signup-otp", json=signup_phone | {"otp": sent["staff_login"]}
                    )
                ).status_code == 400
            proof = await client.post(
                api + "verify-signup-otp", json=signup_phone | {"otp": sent["signup_otp"]}
            )
            assert proof.status_code == 200
            req = signup_phone | {
                "verificationToken": proof.json()["verificationToken"],
                "instituteName": "Synthetic",
                "teacherName": "Fixture",
            }
            registered = await client.post(api + "complete-signup", json=req)
            assert registered.status_code == 201, registered.text
            assert (await client.post(api + "complete-signup", json=req)).status_code == 401

            invite_phone = str(secrets.randbelow(10**9) + 10**9)
            async with owner(settings) as db:
                await db.execute(
                    'UPDATE "Institute" SET "phoneNumber"=%s WHERE id=%s',
                    (invite_phone, prefix + "C"),
                )
            resend = await client.post(
                "/api/onboarding/resend-setup-link", json={"phone": invite_phone}
            )
            assert resend.status_code == 200
            invite = sent["setup_invite"]
            assert invite not in resend.text
            assert (await client.get(f"/api/invites/{invite}")).status_code == 200
            body = {
                "token": invite,
                "coachingFeeMode": "CURRENT_DUE_BASED",
                "subjectsOffered": ["Math"],
                "allowedClasses": ["10"],
                "isPubliclyListed": False,
            }
            activated = await client.post(api + "setup-account", json=body)
            assert activated.status_code == 200, activated.text
            assert (await client.post(api + "setup-account", json=body)).status_code == 404
            async with owner(settings) as db:
                setup = await (
                    await db.execute(
                        'SELECT config,"subjectsOffered","isPubliclyListed" FROM "Institute" WHERE id=%s',
                        (prefix + "C",),
                    )
                ).fetchone()
                assert setup is not None
                assert isinstance(setup[0], dict) and setup[0]["allowedClasses"] == ["10"]
                assert setup[1:] == (["Math"], False)

    asyncio.run(scenario())


@pytest.mark.postgres
def test_super_admin_reauthentication_and_scope(pg_settings: Settings) -> None:
    async def scenario() -> None:
        settings = enabled(pg_settings)
        prefix = secrets.token_hex(5)
        await seed(settings, prefix)
        root_name = prefix + "@example.invalid"
        async with owner(settings) as db:
            await db.execute(
                'UPDATE "Admin" SET username=%s WHERE id=%s', (root_name, prefix + "root")
            )
        sent: dict[str, str] = {}

        def sink(purpose: str, recipient: str, code: str) -> None:
            assert recipient == root_name
            sent[purpose] = code
            if delivery_failed:
                raise RuntimeError("synthetic provider unavailable")

        delivery_failed = True
        app = create_app(settings, otp_sink=sink)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://fixture"
            ) as client,
        ):
            root = await login(client, root_name)
            target = await login(client, root_name)
            staff = await login(client, prefix + "admin")
            headers = header(root["token"])
            target_id = jwt.decode(target["token"], KEY, algorithms=["HS256"])["sessionId"]
            reauth = "/api/super-admin/security/reauth/"
            revoke = f"/api/super-admin/system/sessions/{target_id}/revoke"
            action = {"actionClass": "SYSTEM_SESSION_REVOKE"}
            reason = {"reason": "Fixture-only revocation"}
            assert (
                await client.post(reauth + "send", headers=header(staff["token"]), json=action)
            ).status_code == 403
            assert (await client.post(revoke, headers=headers, json=reason)).status_code == 403
            unavailable = await client.post(reauth + "send", headers=headers, json=action)
            assert unavailable.status_code == 503
            assert unavailable.json() == {"error": "REAUTH_DELIVERY_FAILED"}
            delivery_failed = False
            start = await client.post(reauth + "send", headers=headers, json=action)
            assert start.status_code == 200, start.text
            challenge = start.json()["data"]["challengeId"]
            correct = {"challengeId": challenge, "otp": sent["super_reauth"]}
            assert (
                await client.post(reauth + "verify", headers=header(target["token"]), json=correct)
            ).status_code == 400
            verified = await client.post(reauth + "verify", headers=headers, json=correct)
            assert verified.status_code == 200, verified.text
            action_headers = headers | {"X-Superadmin-Challenge": challenge}
            support = "/api/super-admin/support-sessions"
            scoped = reason | {"instituteId": prefix + "A"}
            assert (
                await client.post(support, headers=action_headers, json=scoped)
            ).status_code == 403
            assert (
                await client.post(
                    revoke,
                    headers=header(target["token"]) | {"X-Superadmin-Challenge": challenge},
                    json=reason,
                )
            ).status_code == 403
            done = await client.post(revoke, headers=action_headers, json=reason)
            assert done.status_code == 200, done.text
            assert (
                await client.post(revoke, headers=action_headers, json=reason)
            ).status_code == 403
            assert (
                await client.get("/api/auth/me", headers=header(target["token"]))
            ).status_code == 403
            assert (
                await client.post(
                    "/api/auth/refresh", json={"refreshToken": target["refreshToken"]}
                )
            ).status_code == 401

            support_challenge = await client.post(
                reauth + "send", headers=headers, json={"actionClass": "SUPPORT_SESSION"}
            )
            assert support_challenge.status_code == 200
            support_id = support_challenge.json()["data"]["challengeId"]
            assert (
                await client.post(
                    reauth + "verify",
                    headers=headers,
                    json={
                        "challengeId": support_id,
                        "otp": sent["super_reauth"],
                    },
                )
            ).status_code == 200
            support_headers = headers | {"X-Superadmin-Challenge": support_id}
            started = await client.post(support, headers=support_headers, json=scoped)
            assert started.status_code == 201, started.text
            result = started.json()["data"]
            assert (
                await client.get("/api/auth/me", headers=header(result["supportToken"]))
            ).status_code == 403
            auth = app.state.auth
            async with auth.sessions.session() as db:
                delegated = await support_actor(auth, db, result["supportToken"], prefix + "A")
                assert delegated.role == "SUPPORT_SESSION"
                with pytest.raises(AuthError):
                    await support_actor(auth, db, result["supportToken"], prefix + "B")
            assert (
                await client.request(
                    "DELETE", support + "/" + result["session"]["id"], headers=headers, json=reason
                )
            ).status_code == 200
            async with auth.sessions.session() as db:
                with pytest.raises(AuthError):
                    await support_actor(auth, db, result["supportToken"], prefix + "A")

    asyncio.run(scenario())


@pytest.mark.postgres
def test_stale_role_expired_session_and_wrong_purpose(pg_settings: Settings) -> None:
    async def scenario() -> None:
        settings = enabled(pg_settings)
        prefix = secrets.token_hex(5)
        await seed(settings, prefix)
        app = create_app(settings)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://fixture"
            ) as client,
        ):
            expired = await login(client, prefix + "admin")
            stale = await login(client, prefix + "teacher")
            claims = jwt.decode(expired["token"], KEY, algorithms=["HS256"])
            for patch in (
                {"tokenUse": "student"},
                {"purpose": "STAFF_ACCOUNT_SELECTION"},
                {"kind": "SUPPORT_SESSION"},
            ):
                wrong = jwt.encode(claims | patch, KEY, algorithm="HS256")
                denied = await client.get("/api/auth/me", headers=header(wrong))
                assert denied.status_code == 403
            async with owner(settings) as db:
                await db.execute(
                    """UPDATE "AdminSession" SET "expiresAt"=(now() AT TIME ZONE 'UTC')-interval '1 second'
                    WHERE id=%s""",
                    (claims["sessionId"],),
                )
                await db.execute(
                    """UPDATE "Admin" SET role='INSTITUTE_ADMIN' WHERE id=%s""",
                    (prefix + "teacher",),
                )
            for old in (expired, stale):
                denied = await client.get("/api/auth/me", headers=header(old["token"]))
                assert denied.status_code == 403
                refresh = await client.post(
                    "/api/auth/refresh", json={"refreshToken": old["refreshToken"]}
                )
                assert refresh.status_code == 401
            current = await login(client, prefix + "teacher")
            assert current["role"] == "INSTITUTE_ADMIN"
            denied = await client.post(
                "/api/super-admin/security/reauth/send",
                headers=header(current["token"]),
                json={"actionClass": "SUPPORT_SESSION"},
            )
            assert denied.status_code == 403

    asyncio.run(scenario())


@pytest.mark.postgres
def test_otp_expiry_cooldown_attempt_limit_and_signup_proof(pg_settings: Settings) -> None:
    async def scenario() -> None:
        settings = enabled(pg_settings)
        deliveries: list[tuple[str, str, str]] = []
        delivery_failed = True

        def sink(purpose: str, recipient: str, code: str) -> None:
            deliveries.append((purpose, recipient, code))
            if delivery_failed:
                raise RuntimeError("synthetic provider unavailable")

        app = create_app(settings, otp_sink=sink)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://fixture"
            ) as client,
        ):
            base = "/api/auth/"
            expired = {"phone": str(secrets.randbelow(10**9) + 7 * 10**9)}
            limited = {"phone": str(secrets.randbelow(10**9) + 8 * 10**9)}
            failed = await client.post(base + "send-signup-otp", json=expired)
            assert failed.status_code == 503
            first_code = deliveries.pop()[2]
            assert first_code not in failed.text and "synthetic provider" not in failed.text
            assert (
                await client.post(base + "verify-signup-otp", json=expired | {"otp": first_code})
            ).status_code == 400
            delivery_failed = False
            assert (await client.post(base + "send-signup-otp", json=expired)).status_code == 200
            assert (await client.post(base + "send-signup-otp", json=expired)).status_code == 200
            assert len(deliveries) == 1
            expired_code = deliveries[0][2]
            flow: Identity = app.state.identity
            async with owner(settings) as db:
                await db.execute(
                    """UPDATE "OtpToken" SET "expiresAt"=(now() AT TIME ZONE 'UTC')-interval '1 second'
                    WHERE identifier=%s""",
                    (flow.identifier("signup_otp", expired["phone"]),),
                )
            assert (
                await client.post(base + "verify-signup-otp", json=expired | {"otp": expired_code})
            ).status_code == 400
            assert (await client.post(base + "send-signup-otp", json=limited)).status_code == 200
            valid = deliveries[-1][2]
            wrong = str((int(valid) + 1) % 1_000_000).zfill(6)
            for _ in range(6):
                response = await client.post(
                    base + "verify-signup-otp", json=limited | {"otp": wrong}
                )
                assert response.status_code == 400
            denied = await client.post(base + "verify-signup-otp", json=limited | {"otp": valid})
            assert denied.status_code == 429
            invalid = await client.post(
                base + "complete-signup",
                json=limited
                | {
                    "instituteName": "Unauthorized fixture",
                    "teacherName": "Synthetic",
                    "verificationToken": "fixture-invalid-proof",
                    "role": "SUPER_ADMIN",
                },
            )
            assert invalid.status_code == 401
            async with owner(settings) as db:
                row = await (
                    await db.execute(
                        """SELECT count(*) FROM "Institute"
                        WHERE "phoneNumber"=%s OR "claimedPhone"=%s""",
                        (limited["phone"], limited["phone"]),
                    )
                ).fetchone()
                assert row == (0,)

    asyncio.run(scenario())


@pytest.mark.postgres
def test_auth_fixture_schema_and_privilege_boundaries(pg_settings: Settings) -> None:
    async def scenario() -> None:
        cfg = enabled(pg_settings)
        database = Database(cfg, auth_writer=True)
        try:
            async with database.engine.connect() as connection:
                await connection.run_sync(check_auth_catalog)
        finally:
            await database.close()

    asyncio.run(scenario())


def check_auth_catalog(connection: Connection) -> None:
    expected = {
        "Admin": {
            "id": "TEXT",
            "password": "TEXT",
            "passwordVersion": "INTEGER",
            "instituteId": "TEXT",
        },
        "AdminSession": {
            "id": "TEXT",
            "adminId": "TEXT",
            "expiresAt": "TIMESTAMP",
            "revokedAt": "TIMESTAMP",
        },
        "RefreshToken": {"token": "TEXT", "sessionId": "TEXT", "expiresAt": "TIMESTAMP"},
        "OtpToken": {
            "identifier": "TEXT",
            "otp": "TEXT",
            "expiresAt": "TIMESTAMP",
            "verified": "BOOLEAN",
        },
        "InviteToken": {
            "token": "TEXT",
            "isUsed": "BOOLEAN",
            "expiresAt": "TIMESTAMP",
            "enrollmentIntent": "JSONB",
        },
        "Institute": {"status": "TEXT", "email": "TEXT", "plan": "VARCHAR(11)", "config": "JSONB"},
        "Student": {"instituteId": "TEXT", "status": "TEXT", "parentWhatsapp": "TEXT"},
        "Enrollment": {
            "instituteId": "TEXT",
            "studentId": "TEXT",
            "batchId": "TEXT",
            "status": "VARCHAR(6)",
            "startedAt": "TIMESTAMP",
            "endedAt": "TIMESTAMP",
        },
        "Batch": {"instituteId": "TEXT", "teacherId": "TEXT"},
        "Test": {"instituteId": "TEXT", "teacherId": "TEXT"},
        "SuperAdminReauthChallenge": {
            "otpHash": "TEXT",
            "attempts": "INTEGER",
            "verifiedAt": "TIMESTAMP",
        },
        "SuperAdminAuditLog": {"actorAdminId": "TEXT", "correlationId": "TEXT"},
        "SuperAdminSupportSession": {
            "adminId": "TEXT",
            "instituteId": "TEXT",
            "expiresAt": "TIMESTAMP",
            "endedAt": "TIMESTAMP",
        },
    }
    catalog = inspect(connection)
    for relation, types in expected.items():
        data = {c["name"]: str(c["type"]) for c in catalog.get_columns(relation, schema="public")}
        assert {k: data[k] for k in types} == types, relation
    for relation, column in (
        ("RefreshToken", "token"),
        ("OtpToken", "identifier"),
        ("InviteToken", "token"),
    ):
        assert any(
            index["unique"] and index["column_names"] == [column]
            for index in catalog.get_indexes(relation, schema="public")
        ), relation
    for relation in ("FeeRecord", "FeePayment", "LearningRevision", "_prisma_migrations"):
        assert (
            connection.execute(
                text("SELECT has_table_privilege(:relation,'SELECT,UPDATE,INSERT,DELETE')"),
                {"relation": f'public."{relation}"'},
            ).scalar_one()
            is False
        )
    assert (
        connection.execute(
            text("""SELECT has_column_privilege('public."Admin"','role','UPDATE')
        OR has_column_privilege('public."Institute"','status','UPDATE')
        OR has_column_privilege('public."Institute"','email','UPDATE')""")
        ).scalar_one()
        is False
    )
