"""Acceptance checks for actual Express and FastAPI identity handlers on disposable databases."""

import argparse
import asyncio
import json
import re
import secrets
import signal
import sys
import tempfile
from pathlib import Path
from typing import Any

import bcrypt
import httpx
import jwt

from scripts.auth_parity import KEY, PASSWORD, ROOT, connect, fixture_env, launch, line, measure

AUTH = "/api/auth/"
LEARNER = "/api/student-portal/"
SUPER = "/api/super-admin/"
REAUTH = SUPER + "security/reauth/"
SUPPORT = SUPER + "support-sessions"
AUTH_PAIR = {"success", "token", "refreshToken", "role", "adminId"}


async def seed(env: dict[str, str], prefix: str, phones: list[str], hashed: str) -> None:
    async with await connect(env) as db:
        for suffix, phone in zip(
            ("a", "b", "invite", "choice-a", "choice-b"),
            (phones[0], None, phones[2], phones[4], phones[4]),
            strict=True,
        ):
            tenant = prefix + suffix
            await db.execute(
                """INSERT INTO "Institute"
                (id,name,slug,email,"phoneNumber","teacherName",plan,"updatedAt")
                VALUES (%s,%s,%s,%s,%s,'Synthetic teacher','BASIC',now())""",
                (tenant, f"Synthetic {suffix}", tenant, tenant + "@example.invalid", phone),
            )
        for label, suffix, role in (
            ("staff", "a", "INSTITUTE_ADMIN"),
            ("other", "b", "TEACHER"),
            ("root", "", "SUPER_ADMIN"),
            ("first-choice", "choice-a", "INSTITUTE_ADMIN"),
            ("second-choice", "choice-b", "INSTITUTE_ADMIN"),
        ):
            username = prefix + label + ("@example.invalid" if label == "root" else "")
            await db.execute(
                """INSERT INTO "Admin" (id,username,password,"instituteId",role)
                VALUES (%s,%s,%s,%s,%s)""",
                (prefix + label, username, hashed, prefix + suffix if suffix else None, role),
            )
        for suffix, student_count in (("a", 2), ("b", 1)):
            tenant = prefix + suffix
            batch = tenant + "-batch"
            await db.execute(
                """INSERT INTO "Batch" (id,name,"instituteId","updatedAt")
                VALUES (%s,'Synthetic batch',%s,now())""",
                (batch, tenant),
            )
            for index in range(student_count):
                student = tenant + "-learner-" + str(index)
                await db.execute(
                    """INSERT INTO "Student"
                    (id,name,"parentName","parentWhatsapp",status,"instituteId","updatedAt")
                    VALUES (%s,%s,'Synthetic guardian',%s,'ACTIVE',%s,now())""",
                    (student, f"Synthetic learner {index}", phones[1], tenant),
                )
                await db.execute(
                    """INSERT INTO "Enrollment"
                    (id,"instituteId","studentId","batchId","startedAt","updatedAt")
                    VALUES (%s,%s,%s,%s,now()-interval '1 day',now())""",
                    (student + "-enrolled", tenant, student, batch),
                )


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": "Bearer " + token}


def claims(token: str) -> dict[str, Any]:
    return jwt.decode(token, KEY, algorithms=["HS256"], options={"require": ["exp", "iat"]})


async def delivery(run: asyncio.subprocess.Process, kind: str) -> str:
    run.send_signal(signal.SIGUSR1)
    data = json.loads(await line(run, b"M2_DELIVERY="))
    if not isinstance(data, dict) or data.get("kind") != kind:
        raise AssertionError(f"Expected captured {kind} delivery")
    value = data.get("value")
    pattern = r"\d{6}" if kind == "otp" else r"[0-9a-f]{48}"
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise AssertionError(f"Unexpected fixture {kind} format")
    return value


class Scenario:
    def __init__(
        self, client: httpx.AsyncClient, run: asyncio.subprocess.Process, python: bool
    ) -> None:
        self.client = client
        self.run = run
        self.python = python
        self.evidence: dict[str, Any] = {}

    async def call(
        self,
        name: str,
        method: str,
        path: str,
        expected: int,
        *,
        body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        response = await self.client.request(method, path, json=body, headers=headers)
        assert response.status_code == expected, f"{name}: {response.status_code} != {expected}"
        assert "set-cookie" not in response.headers, name
        data = (
            response.json()
            if "application/json" in response.headers.get("content-type", "")
            else {}
        )
        assert isinstance(data, dict), name
        assert not response.is_success or data, name
        self.evidence[name] = {
            "status": response.status_code,
            "keys": sorted(data),
            "setCookie": False,
            "noStore": "no-store" in response.headers.get("cache-control", ""),
        }
        return data

    async def staff_and_learner(self, prefix: str, phones: list[str]) -> None:
        phone = {"phone": phones[0]}
        await self.call("staffSend", "POST", AUTH + "send-mobile-otp", 200, body=phone)
        code = await delivery(self.run, "otp")
        await self.call(
            "staffOtpCooldown",
            "POST",
            AUTH + "send-mobile-otp",
            200 if self.python else 429,
            body=phone,
        )
        wrong = str((int(code) + 1) % 1_000_000).zfill(6)
        await self.call(
            "staffWrongOtp", "POST", AUTH + "verify-mobile-otp", 400, body=phone | {"otp": wrong}
        )
        pair = await self.call(
            "staffVerify", "POST", AUTH + "verify-mobile-otp", 200, body=phone | {"otp": code}
        )
        assert AUTH_PAIR <= pair.keys()
        staff = claims(pair["token"])
        assert staff["id"] == prefix + "staff" and staff["instituteId"] == prefix + "a"
        assert staff["role"] == "INSTITUTE_ADMIN" and len(pair["refreshToken"]) == 80
        await self.call("staffProfile", "GET", AUTH + "me", 200, headers=bearer(pair["token"]))
        await self.call(
            "staffOtpReplay", "POST", AUTH + "verify-mobile-otp", 400, body=phone | {"otp": code}
        )

        choice = {"phone": phones[4]}
        await self.call("staffChoiceSend", "POST", AUTH + "send-mobile-otp", 200, body=choice)
        choice_code = await delivery(self.run, "otp")
        options = await self.call(
            "staffChoiceVerify",
            "POST",
            AUTH + "verify-mobile-otp",
            200,
            body=choice | {"otp": choice_code},
        )
        assert options["multipleAccounts"] is True
        assert {option["adminId"] for option in options["accounts"]} == {
            prefix + "first-choice",
            prefix + "second-choice",
        }
        choice_proof = {"tempAuthToken": options["tempAuthToken"]}
        await self.call(
            "staffChoiceOutOfScope",
            "POST",
            AUTH + "select-account",
            403,
            body=choice_proof | {"adminId": prefix + "other"},
        )
        choice_body = choice_proof | {"adminId": prefix + "second-choice"}
        picked = await self.call(
            "staffChoiceSelected",
            "POST",
            AUTH + "select-account",
            200,
            body=choice_body,
        )
        assert claims(picked["token"])["instituteId"] == prefix + "choice-b"
        if self.python:
            await self.call(
                "staffChoiceReplay",
                "POST",
                AUTH + "select-account",
                401,
                body=choice_body,
            )

        body = {"instituteSlug": prefix + "a", "mobileNumber": phones[1]}
        pending = await self.call("learnerSend", "POST", LEARNER + "login", 200, body=body)
        assert pending["requiresOtp"] is True
        if self.python:
            assert pending.get("student") is None
        proof = await delivery(self.run, "otp")
        selected = await self.call(
            "learnerVerify", "POST", LEARNER + "verify-login-otp", 200, body=body | {"otp": proof}
        )
        ids = {student["id"] for student in selected["students"]}
        assert ids == {prefix + "a-learner-0", prefix + "a-learner-1"}
        selection = {"selectionToken": selected["selectionToken"]}
        await self.call(
            "learnerOutOfScope",
            "POST",
            LEARNER + "select-account",
            403,
            body=selection | {"studentId": prefix + "b-learner-0"},
        )
        student_id = prefix + "a-learner-0"
        account = await self.call(
            "learnerSelect",
            "POST",
            LEARNER + "select-account",
            200,
            body=selection | {"studentId": student_id},
        )
        token = claims(account["token"])
        assert token["studentId"] == student_id and token["instituteId"] == prefix + "a"
        assert token["role"] == "STUDENT" and token["sessionPurpose"] == "STUDENT_PORTAL"
        self.evidence["learnerTokenTtlSeconds"] = token["exp"] - token["iat"]
        if self.python:
            await self.call(
                "learnerSelectionReplay",
                "POST",
                LEARNER + "select-account",
                401,
                body=selection | {"studentId": student_id},
            )
        await self.call(
            "learnerOtpReplay",
            "POST",
            LEARNER + "verify-login-otp",
            400,
            body=body | {"otp": proof},
        )

    async def onboarding(self, env: dict[str, str], prefix: str, phones: list[str]) -> None:
        body = {"phone": phones[3], "teacherName": "Synthetic teacher", "instituteName": prefix}
        await self.call(
            "signupUnauthorized",
            "POST",
            AUTH + "complete-signup",
            401,
            body=body | {"verificationToken": "fixture-invalid-proof"},
        )
        await self.call("signupSend", "POST", AUTH + "send-signup-otp", 200, body=body)
        code = await delivery(self.run, "otp")
        verified = await self.call(
            "signupVerify", "POST", AUTH + "verify-signup-otp", 200, body=body | {"otp": code}
        )
        signup = body | {"verificationToken": verified["verificationToken"]}
        account = await self.call(
            "signupComplete", "POST", AUTH + "complete-signup", 201, body=signup
        )
        assert AUTH_PAIR <= account.keys()
        signed = claims(account["token"])
        assert signed["role"] == "INSTITUTE_ADMIN" and signed["id"] == account["adminId"]
        await self.call(
            "signupReplay",
            "POST",
            AUTH + "complete-signup",
            401 if self.python else 409,
            body=signup,
        )
        resend = {"phone": phones[2]}
        await self.call(
            "setupResend", "POST", "/api/onboarding/resend-setup-link", 200, body=resend
        )
        token = await delivery(self.run, "setup")
        await self.call("setupLookup", "GET", "/api/invites/" + token, 200)
        activation = {
            "token": token,
            "coachingFeeMode": "CURRENT_DUE_BASED",
            "subjectsOffered": ["Math"],
            "allowedClasses": ["10"],
            "isPubliclyListed": False,
        }
        activated = await self.call(
            "setupActivate",
            "POST",
            AUTH + "setup-account",
            200,
            body=activation,
        )
        assert AUTH_PAIR <= activated.keys()
        assert claims(activated["token"])["instituteId"] == prefix + "invite"
        await self.call(
            "setupPostUseLookup", "GET", "/api/invites/" + token, 404 if self.python else 400
        )
        async with await connect(env) as db:
            row = await (
                await db.execute(
                    """SELECT i."coachingFeeMode"::text,i."subjectsOffered", i."isPubliclyListed",
                        i.config->'allowedClasses', t."isUsed",
                        (SELECT count(*) FROM "Admin" a WHERE a."instituteId"=i.id)
                    FROM "Institute" i JOIN "InviteToken" t ON t."instituteId"=i.id
                    WHERE i.id=%s AND t.token=%s""",
                    (prefix + "invite", token),
                )
            ).fetchone()
            assert row == ("CURRENT_DUE_BASED", ["Math"], False, ["10"], True, 1)
        self.evidence["setupPersisted"] = True

    async def privileged(self, env: dict[str, str], prefix: str) -> None:
        credentials = {"username": prefix + "root@example.invalid", "password": PASSWORD}
        operator = await self.call("rootLogin", "POST", AUTH + "login", 200, body=credentials)
        target = await self.call("rootTargetLogin", "POST", AUTH + "login", 200, body=credentials)
        headers = bearer(operator["token"])
        target_id = claims(target["token"])["sessionId"]
        revoke = f"{SUPER}system/sessions/{target_id}/revoke"
        reason = {"reason": "Synthetic support case"}
        scoped = reason | {"instituteId": prefix + "a"}
        await self.call("revokeWithoutProof", "POST", revoke, 403, body=reason, headers=headers)
        for action, route in (("SYSTEM_SESSION_REVOKE", revoke), ("SUPPORT_SESSION", SUPPORT)):
            started = await self.call(
                action + "Send",
                "POST",
                REAUTH + "send",
                200,
                body={"actionClass": action},
                headers=headers,
            )
            otp = await delivery(self.run, "otp")
            cid = started["data"]["challengeId"]
            verification = {"challengeId": cid, "otp": otp}
            checked = await self.call(
                action + "Verify",
                "POST",
                REAUTH + "verify",
                200,
                body=verification,
                headers=headers,
            )
            assert checked["data"]["actionClass"] == action
            challenge = headers | {"X-Superadmin-Challenge": cid}
            result = await self.call(
                action + "Complete",
                "POST",
                route,
                200 if route == revoke else 201,
                body=reason if route == revoke else scoped,
                headers=challenge,
            )
            if route == revoke:
                await self.call(
                    "revokedStaffCannotRead",
                    "GET",
                    AUTH + "me",
                    403,
                    headers=bearer(target["token"]),
                )
            else:
                data = result["data"]
                grant = claims(data["supportToken"])
                assert grant["kind"] == "SUPPORT_SESSION" and grant["instituteId"] == prefix + "a"
                assert 895 <= grant["exp"] - grant["iat"] <= 900
                assert bool(grant.get("operatorSessionId")) == self.python
                await self.call(
                    "supportCannotReadStaffProfile",
                    "GET",
                    AUTH + "me",
                    403,
                    headers=bearer(data["supportToken"]),
                )
                support_id = data["session"]["id"]
                if not self.python:
                    allowed = await self.call(
                        "supportReadsScopedTicketList",
                        "GET",
                        "/api/support/tickets",
                        200,
                        headers=bearer(data["supportToken"]),
                    )
                    assert allowed["success"] is True
                await self.call(
                    "supportEnd",
                    "DELETE",
                    SUPPORT + "/" + support_id,
                    200,
                    body=reason,
                    headers=headers,
                )
                if not self.python:
                    await self.call(
                        "endedSupportCannotReadTickets",
                        "GET",
                        "/api/support/tickets",
                        403,
                        headers=bearer(data["supportToken"]),
                    )
                async with await connect(env) as db:
                    row = await (
                        await db.execute(
                            """SELECT s."endedAt" IS NOT NULL,
                              (SELECT count(*) FROM "SuperAdminAuditLog" l
                               WHERE l."supportSessionId"=s.id
                               AND l.action IN ('SUPPORT_SESSION_STARTED','SUPPORT_SESSION_ENDED'))
                            FROM "SuperAdminSupportSession" s WHERE s.id=%s""",
                            (support_id,),
                        )
                    ).fetchone()
                    assert row == (True, 2)
        self.evidence["supportAuditPersisted"] = True

    async def profile_benchmark(self, username: str) -> None:
        account = await self.call(
            "benchmarkStaffSignIn",
            "POST",
            AUTH + "login",
            200,
            body={"username": username, "password": PASSWORD},
        )
        errors = 0

        async def profile() -> None:
            nonlocal errors
            try:
                response = await self.client.get(AUTH + "me", headers=bearer(account["token"]))
                if response.status_code != 200:
                    errors += 1
            except httpx.HTTPError:
                errors += 1

        await asyncio.gather(*(profile() for _ in range(8)))
        trials = []
        for concurrency in (1, 4, 8):
            for trial in range(1, 4):
                before = errors
                result = await measure(self.run, profile, 24, concurrency)
                trials.append(result | {"trial": trial, "errors": errors - before})
        self.evidence["profileBenchmark"] = {"warmupRequests": 8, "trials": trials}
        assert errors == 0, "Unexpected profile responses or transport errors during benchmark"


async def run(express: Path, python: Path, node: str) -> dict[str, Any]:
    express_env, python_env = fixture_env(express), fixture_env(python)
    for name in ("MATHLOGS_DB_SOCKET", "MATHLOGS_DB_ISOLATION_ID"):
        if express_env[name] == python_env[name]:
            raise ValueError("The runtimes require separate fixtures")
    prefix = "identity-" + secrets.token_hex(5) + "-"
    phone_prefix = "700" + str(secrets.randbelow(1_000_000)).zfill(6)
    phones = [phone_prefix + str(n) for n in range(5)]
    hashed = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt(rounds=10)).decode()
    output: dict[str, Any] = {}
    envs = (("Express", express_env), ("FastAPI", python_env))
    scripts = ROOT / "backend/scripts"
    loader = ROOT / "server/node_modules/tsx/dist/loader.mjs"
    with tempfile.TemporaryDirectory(prefix="mathlogs-identity-") as temp:
        for runtime, env in envs:
            env.update(
                HOME=temp,
                DOTENV_CONFIG_PATH="/dev/null",
                MATHLOGS_IDENTITY_PARITY="1",
                SUPPORT_FEATURE_ENABLED="true",
                PYTHONPATH=str(ROOT / "backend"),
            )
            await seed(env, prefix, phones, hashed)
            local = runtime == "FastAPI"
            command = (
                [sys.executable, "-m", "scripts.python_auth_fixture"]
                if local
                else [
                    node,
                    "--import",
                    str(loader),
                    str(scripts / "express_auth_fixture.cjs"),
                    "serve",
                ]
            )
            async with (
                launch(command, env, Path(temp)) as (process, origin),
                httpx.AsyncClient(base_url=origin, trust_env=False) as client,
            ):
                for _ in range(100):
                    try:
                        (await client.get("/readyz" if local else "/health")).raise_for_status()
                        break
                    except httpx.ConnectError:
                        await asyncio.sleep(0.03)
                else:
                    raise RuntimeError("Fixture did not become ready")
                flow = Scenario(client, process, local)
                await flow.staff_and_learner(prefix, phones)
                await flow.onboarding(env, prefix, phones)
                await flow.privileged(env, prefix)
                await flow.profile_benchmark(prefix + "staff")
                output[runtime] = flow.evidence
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--express", required=True, type=Path)
    parser.add_argument("--python", required=True, type=Path)
    parser.add_argument("--node", required=True)
    args = parser.parse_args()
    print(json.dumps(asyncio.run(run(args.express, args.python, args.node)), indent=2))


if __name__ == "__main__":
    main()
