import asyncio
import os
from uuid import uuid4

import psycopg
import pytest
from pydantic import SecretStr

from mathlogs.auth import AuthError
from mathlogs.database import Database
from mathlogs.learner_sessions import lock_learner_session
from mathlogs.settings import Settings


@pytest.mark.postgres
def test_express_session_contract_on_auth_reader(pg_settings: Settings) -> None:
    if os.getenv("M2_SESSION_PROPOSAL_FIXTURE") != "1":
        pytest.skip("The learner session proposal is only installed in its explicit fixture")

    async def run() -> None:
        settings = Settings.model_validate(
            pg_settings.model_dump()
            | {
                "auth_enabled": True,
                "auth_signing_key": SecretStr("fixture-only-session-reader-key-12345"),
            }
        )
        sid, tenant = str(uuid4()), str(uuid4())
        async with await psycopg.AsyncConnection.connect(
            host=str(settings.db_socket),
            port=settings.db_port,
            dbname="mathlogs_m1",
            user="mathlogs_m1_owner",
        ) as owner:
            await owner.execute(
                'INSERT INTO "Institute" (id,name,"updatedAt") VALUES (%s,%s,now())',
                (tenant, "Synthetic"),
            )
            await owner.execute(
                """INSERT INTO "Student" (id,"instituteId",name,"parentName","parentWhatsapp",status,"updatedAt")
                VALUES (%s,%s,'Synthetic','Synthetic','0000000000','ACTIVE',now())""",
                (tenant, tenant),
            )
            await owner.execute(
                """INSERT INTO "StudentPortalSession" (id,"studentId","instituteId","expiresAt")
                VALUES (%s,%s,%s,clock_timestamp()+interval '1 hour')""",
                (sid, tenant, tenant),
            )
            await owner.commit()
            database = Database(settings, auth_writer=True)
            claims = {"sid": sid, "studentId": tenant, "instituteId": tenant}
            try:
                async with database.sessions.transaction() as db:
                    await lock_learner_session(db, claims)
                async with database.sessions.transaction() as db:
                    with pytest.raises(AuthError):
                        await lock_learner_session(db, {**claims, "instituteId": "other"})
                await owner.execute(
                    'UPDATE "StudentPortalSession" SET "revokedAt"=clock_timestamp() WHERE id=%s',
                    (sid,),
                )
                await owner.commit()
                async with database.sessions.transaction() as db:
                    with pytest.raises(AuthError):
                        await lock_learner_session(db, claims)
            finally:
                await database.close()

    asyncio.run(run())
