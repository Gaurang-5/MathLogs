import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Literal, cast

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse

from .contracts import ErrorBody, WireModel
from .database import Database
from .http import FoundationMiddleware, error_response
from .settings import Settings, load_settings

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


def create_app(settings: Settings | None = None) -> FastAPI:
    configured = settings if settings is not None else load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        logging.getLogger("mathlogs").setLevel(configured.log_level)
        database = Database(configured)
        app.state.database = database
        try:
            yield
        finally:
            del app.state.database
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
    if configured.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(configured.cors_origins),
            allow_methods=["GET"],
            allow_headers=["X-Correlation-Id"],
            expose_headers=["X-Correlation-Id"],
        )
    app.add_middleware(FoundationMiddleware, settings=configured)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, _: RequestValidationError) -> JSONResponse:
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
        if await database.check():
            return Readiness()
        return error_response(
            503, "DATABASE_UNAVAILABLE", "Database unavailable", request.state.request_id
        )

    @app.get("/version")
    async def version() -> Version:
        return Version()

    return app
