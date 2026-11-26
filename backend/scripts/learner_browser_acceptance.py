"""Drive the existing browser quiz journey against a private Express fixture."""

import argparse
import asyncio
import json
import secrets
import shutil
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import jwt
from psycopg.types.json import Jsonb

from scripts.auth_parity import ROOT, connect, fixture_env, launch, line
from scripts.identity_parity import delivery, seed
from scripts.otp_fixture_acceptance import MIN_FREE


async def run(
    fixture: Path, node: str, playwright: Path, chromium: Path, *, in_tab_expiry: bool = False
) -> dict[str, Any]:
    env = fixture_env(fixture)
    prefix = "fixture-m2-" + secrets.token_hex(6) + "-"
    phones = ["8" + str(secrets.randbelow(10**9)).zfill(9) for _ in range(5)]
    await seed(env, prefix, phones, "synthetic-password-unused")
    tenant = prefix + "b"
    learner = tenant + "-learner-0"
    quiz, attempt = prefix + "quiz", prefix + "attempt"
    diagram = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='48'%20height='48'%3E%3Cpath%20d='M2%2046L24%202L46%2046Z'/%3E%3C/svg%3E"
    questions: list[dict[str, Any]] = [
        {
            "id": quiz + "-1",
            "questionText": "Synthetic selected variant",
            "options": ["B", "A"],
            "marks": 1,
            "correctOption": "A",
            "figureUrl": diagram,
        },
        {
            "id": quiz + "-2",
            "questionText": "Synthetic second question",
            "options": ["C", "D"],
            "marks": 1,
            "correctOption": "C",
        },
    ]
    started = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    cases = [
        {
            "quizId": quiz,
            "attemptId": attempt,
            "batchId": tenant + "-batch",
            "deadlineAt": (started + timedelta(minutes=10)).isoformat(),
            "questions": questions,
        },
        {
            "quizId": quiz + "-missing",
            "attemptId": attempt + "-missing",
            "batchId": tenant + "-batch",
            "deadlineAt": (started + timedelta(minutes=10)).isoformat(),
            "questions": questions,
        },
        {
            "quizId": quiz + "-closed",
            "attemptId": attempt + "-closed",
            "batchId": tenant + "-batch",
            "deadlineAt": started.isoformat(),
            "questions": questions,
        },
    ]
    async with await connect(env) as db:
        await db.execute(
            'INSERT INTO "OnlineQuiz" (id,title,"timeLimitMins","totalMarks","instituteId",'
            '"batchId","isFinalized","isPublic","updatedAt") VALUES (%s,%s,10,2,%s,%s,true,false,now())',
            (quiz, "Synthetic learner continuity", tenant, tenant + "-batch"),
        )
        for index, question in enumerate(questions):
            await db.execute(
                'INSERT INTO "QuizQuestion" (id,"quizId","questionText","orderIndex",options,"correctOption")'
                "VALUES (%s,%s,%s,%s,%s,%s)",
                (
                    question["id"],
                    quiz,
                    "Changed live bank question",
                    index,
                    Jsonb(list(reversed(question["options"]))),
                    question["correctOption"],
                ),
            )
        await db.execute(
            'INSERT INTO "QuizSubmission" (id,"quizId","studentId","startedAt","shuffledQuestions","autoSavedAnswers")'
            "VALUES (%s,%s,%s,%s,%s,%s)",
            (
                attempt,
                quiz,
                learner,
                started.replace(tzinfo=None),
                Jsonb(questions),
                Jsonb({questions[0]["id"]: "A"}),
            ),
        )
        if in_tab_expiry:
            missing_visual = {
                key: value for key, value in questions[0].items() if key != "figureUrl"
            }
            for case, stored in zip(
                cases[1:], ([missing_visual, questions[1]], questions), strict=True
            ):
                await db.execute(
                    'INSERT INTO "OnlineQuiz" (id,title,"totalMarks","instituteId","batchId","isPublic","updatedAt")'
                    " VALUES (%s,'Synthetic recovery error',2,%s,%s,false,now())",
                    (case["quizId"], tenant, case["batchId"]),
                )
                await db.execute(
                    'INSERT INTO "QuizSubmission" (id,"quizId","studentId","startedAt","shuffledQuestions")'
                    " VALUES (%s,%s,%s,%s,%s)",
                    (
                        case["attemptId"],
                        case["quizId"],
                        learner,
                        started.replace(tzinfo=None),
                        Jsonb(stored),
                    ),
                )

    def token(seconds: int) -> str:
        return jwt.encode(
            {
                "studentId": learner,
                "instituteId": tenant,
                "role": "STUDENT",
                "sessionPurpose": "STUDENT_PORTAL",
                "exp": datetime.now(UTC) + timedelta(seconds=seconds),
            },
            env["JWT_SECRET"],
            algorithm="HS256",
        )

    if in_tab_expiry:
        env["MATHLOGS_BROWSER_RECOVERY_SEED"] = json.dumps({"cases": cases})
    loader = ROOT / "server/node_modules/tsx/dist/loader.mjs"
    scripts = ROOT / "backend/scripts"
    with tempfile.TemporaryDirectory(prefix="mathlogs-learner-browser-") as temporary:
        env |= {"HOME": temporary, "MATHLOGS_IDENTITY_PARITY": "1"}
        async with launch(
            [node, "--import", str(loader), str(scripts / "express_auth_fixture.cjs"), "serve"],
            env,
            Path(temporary),
        ) as (backend, origin):
            browser = await asyncio.create_subprocess_exec(
                node,
                str(scripts / "learner_browser_fixture.cjs"),
                cwd=ROOT,
                env={"HOME": temporary, "PATH": env["PATH"]},
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
            )
            assert browser.stdin is not None and browser.stdout is not None
            try:
                options = {
                    "express": origin,
                    "slug": tenant,
                    "quiz": quiz,
                    "phone": phones[1],
                    "expiredBearer": token(-1),
                    "inTabExpiry": in_tab_expiry,
                    "recoveryCases": [
                        {"quizId": case["quizId"], "attemptId": case["attemptId"]} for case in cases
                    ],
                    "diagram": True,
                    "playwright": str(playwright),
                    "chromium": str(chromium),
                }
                browser.stdin.write((json.dumps(options) + "\n").encode())
                await browser.stdin.drain()
                if in_tab_expiry:
                    await line(browser, b"M2_BROWSER_SESSION")
                    browser.stdin.write((token(7) + "\n").encode())
                    await browser.stdin.drain()
                await asyncio.wait_for(line(browser, b"M2_BROWSER_OTP"), timeout=15)
                if in_tab_expiry:
                    async with await connect(env) as db:
                        await db.execute(
                            'UPDATE "OnlineQuiz" SET "timeLimitMins"=99 WHERE id=%s', (quiz,)
                        )
                browser.stdin.write(((await delivery(backend, "otp")) + "\n").encode())
                await browser.stdin.drain()
                result: dict[str, Any] = json.loads(await line(browser, b"M2_BROWSER_RESULT="))
                browser.stdin.close()
                assert await asyncio.wait_for(browser.wait(), timeout=15) == 0
            finally:
                if browser.returncode is None:
                    browser.terminate()
                    await asyncio.wait_for(browser.wait(), timeout=10)
    async with await connect(env) as db:
        state = await (
            await db.execute(
                'SELECT id,"shuffledQuestions",score,"submittedAt" IS NOT NULL,'
                '(SELECT count(*) FROM "QuizAnswer" WHERE "submissionId"=attempt.id) '
                'FROM "QuizSubmission" AS attempt WHERE "quizId"=%s AND "studentId"=%s',
                (quiz, learner),
            )
        ).fetchall()
        if in_tab_expiry:
            assert state == [(attempt, questions, None, False, 0)]
            negatives = await (
                await db.execute(
                    'SELECT id,"submittedAt",jsonb_exists("shuffledQuestions"->0,\'figureUrl\') '
                    'FROM "QuizSubmission" WHERE id IN (%s,%s) ORDER BY id',
                    (attempt + "-closed", attempt + "-missing"),
                )
            ).fetchall()
            assert negatives == [
                (attempt + "-closed", None, True),
                (attempt + "-missing", None, False),
            ]
            return result | {
                "recoveryWroteSubmission": False,
                "originalAttemptAndErrorCasesUnchanged": True,
            }
        assert state == [(attempt, questions, 1.0, True, 2)]
    return result | {
        "durableSubmissionRows": 1,
        "gradedAnswerRows": 2,
        "pinnedContentUnchangedInDatabase": True,
        "fixturePreseededPinnedDiagram": True,
    }


def main() -> None:
    if not __debug__:
        raise RuntimeError("Fixture verification needs enabled assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("node")
    parser.add_argument("playwright", type=Path)
    parser.add_argument("chromium", type=Path)
    parser.add_argument("--in-tab-expiry", action="store_true")
    args = parser.parse_args()
    assert shutil.disk_usage(ROOT).free >= MIN_FREE
    result = asyncio.run(
        run(
            args.fixture.resolve(strict=True),
            args.node,
            args.playwright.resolve(strict=True),
            args.chromium.resolve(strict=True),
            in_tab_expiry=args.in_tab_expiry,
        )
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
