import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Literal, cast

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse

from .auth import Auth, AuthError
from .auth_routes import handle_auth_error
from .auth_routes import router as auth_router
from .contracts import ErrorBody, WireModel
from .database import Database
from .fixture_otp import FixtureOtp
from .http import FoundationMiddleware, error_response
from .identity import Identity, OtpSink
from .identity_routes import router as identity_router
from .otp_budget import OtpThrottle, PostgresOtpStore
from .settings import Settings, load_settings
from .super_auth import router as super_router

VERSION = "0.1.0"


class Health(WireModel):
    status: Literal["ok"] = "ok"


class Readiness(WireModel):
    status: Literal["ready"] = "ready"
    database: Literal["reachable"] = "reachable"


class Version(WireModel):
    version: str = VERSION


def database_for(request: Request) -> Database:
    return cast(Database, request.app.state.database)


def create_app(settings: Settings | None = None, *, otp_sink: OtpSink | None = None) -> FastAPI:
    configured = settings if settings is not None else load_settings()
    otp_key = configured.fixture_otp_budget_key
    if otp_key is not None and otp_sink is None:
        raise RuntimeError("Fixture OTP throttling requires an injected delivery sink")

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        logging.getLogger("mathlogs").setLevel(configured.log_level)
        database = Database(configured)
        app.state.database = database
        writer = None
        try:
            if configured.auth_enabled:
                assert configured.auth_signing_key is not None
                writer = Database(configured, auth_writer=True)
                if not await writer.check():
                    raise RuntimeError("Disposable auth database is unavailable")
                app.state.auth_database = writer
                app.state.auth = Auth(
                    writer.sessions, configured.auth_signing_key.get_secret_value()
                )
                identity = Identity(
                    app.state.auth,
                    otp_sink,
                    durable_otp=otp_key is not None,
                    learner_sessions_enabled=configured.learner_sessions_enabled,
                )
                app.state.identity = identity
                if otp_key is not None:
                    app.state.fixture_otp = FixtureOtp(
                        identity,
                        OtpThrottle(
                            PostgresOtpStore(writer.sessions), otp_key.get_secret_value().encode()
                        ),
                    )
            yield
        finally:
            if hasattr(app.state, "fixture_otp"):
                del app.state.fixture_otp
            del app.state.database
            if writer is not None:
                await writer.close()
            await database.close()

    app = FastAPI(
        title="MathLogs Python Foundation",
        version=VERSION,
        lifespan=lifespan,
        docs_url="/docs" if configured.docs_enabled else None,
        openapi_url="/openapi.json" if configured.docs_enabled else None,
        redoc_url=None,
        redirect_slashes=False,
        telemetry={"tracing": False, "metrics": False, "logs": False, "auto_configure": False},
    )
    if configured.auth_enabled:
        app.include_router(auth_router)
        app.include_router(identity_router)
        app.include_router(super_router)
        app.add_exception_handler(AuthError, handle_auth_error)  # type: ignore[arg-type]
    if configured.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(configured.cors_origins),
            allow_methods=["GET", "POST", "PATCH", "DELETE"]
            if configured.auth_enabled
            else ["GET"],
            allow_headers=[
                "X-Correlation-Id",
                "Authorization",
                "Content-Type",
                "X-Superadmin-Challenge",
            ]
            if configured.auth_enabled
            else ["X-Correlation-Id"],
            expose_headers=["X-Correlation-Id"],
        )
    app.add_middleware(FoundationMiddleware, settings=configured)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError) -> JSONResponse:
        if configured.auth_enabled and request.url.path.startswith(
            ("/api/auth/", "/api/student-portal/", "/api/onboarding/", "/api/super-admin/")
        ):
            return JSONResponse(
                {
                    "error": "Validation failed",
                    "details": [
                        {"path": list(issue["loc"]), "message": "Invalid value"}
                        for issue in exc.errors()
                    ],
                },
                status_code=400,
            )
        return error_response(422, "INVALID_REQUEST", "Invalid request", request.state.request_id)

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        if exc.status_code == 404:
            return error_response(404, "NOT_FOUND", "Resource not found", request.state.request_id)
        if exc.status_code == 405:
            response = error_response(
                405, "METHOD_NOT_ALLOWED", "Method not allowed", request.state.request_id
            )
            if exc.headers and "Allow" in exc.headers:
                response.headers["Allow"] = exc.headers["Allow"]
            return response
        return error_response(
            exc.status_code, "REQUEST_FAILED", "Request failed", request.state.request_id
        )

    @app.get("/livez")
    async def liveness() -> Health:
        return Health()

    @app.get("/readyz", response_model=Readiness, responses={503: {"model": ErrorBody}})
    async def readiness(
        request: Request, database: Annotated[Database, Depends(database_for)]
    ) -> Readiness | JSONResponse:
        auth_db = cast(Database | None, getattr(request.app.state, "auth_database", None))
        if await database.check() and (auth_db is None or await auth_db.check()):
            return Readiness()
        return error_response(
            503, "DATABASE_UNAVAILABLE", "Database unavailable", request.state.request_id
        )

    @app.get("/version")
    async def version() -> Version:
        return Version()

    return app
