import asyncio
import json
import logging
from time import perf_counter
from uuid import UUID, uuid4

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .contracts import ErrorBody
from .settings import Settings

logger = logging.getLogger("mathlogs.http")


def error_response(status: int, code: str, message: str, request_id: str) -> JSONResponse:
    error = ErrorBody(error=message, code=code, request_id=request_id)
    return JSONResponse(error.model_dump(mode="json"), status_code=status)


def correlation_id(headers: Headers) -> str:
    value = headers.get("x-correlation-id", "")
    if len(value) == 36:
        try:
            parsed = UUID(value)
            if str(parsed) == value and parsed.version == 4:
                return value
        except ValueError:
            pass
    return str(uuid4())


class FoundationMiddleware:
    """Bound request work and emit allowlisted operational fields only."""

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        request_id = correlation_id(headers)
        scope.setdefault("state", {})["request_id"] = request_id
        started = perf_counter()
        status = 500
        outcome = "response"
        sent = False

        async def capture(message: Message) -> None:
            nonlocal status, sent
            if message["type"] == "http.response.start":
                status = message["status"]
                sent = True
                response_headers = MutableHeaders(scope=message)
                response_headers["X-Correlation-Id"] = request_id
                response_headers["Cache-Control"] = "no-store"
                response_headers["X-Content-Type-Options"] = "nosniff"
            await send(message)

        try:
            async with asyncio.timeout(self.settings.request_timeout_seconds):
                body = bytearray()
                while True:
                    chunk = await receive()
                    if chunk["type"] == "http.disconnect":
                        outcome, status = "disconnected", 499
                        return
                    segment = chunk.get("body", b"")
                    if len(body) + len(segment) > self.settings.max_request_bytes:
                        outcome = "body_limit"
                        await error_response(
                            413, "BODY_TOO_LARGE", "Request body too large", request_id
                        )(scope, receive, capture)
                        return
                    body.extend(segment)
                    if not chunk.get("more_body", False):
                        break

                pending = True

                async def replay() -> Message:
                    nonlocal pending
                    if pending:
                        pending = False
                        return {"type": "http.request", "body": bytes(body), "more_body": False}
                    return await receive()

                await self.app(scope, replay, capture)
        except TimeoutError:
            outcome = "timeout"
            if sent:
                raise RuntimeError("Request timed out after the response started") from None
            await error_response(504, "TIMEOUT", "Request timed out", request_id)(
                scope, receive, capture
            )
        except Exception:
            outcome = "internal_error"
            if sent:
                raise RuntimeError("Response interrupted") from None
            await error_response(500, "INTERNAL_ERROR", "Internal server error", request_id)(
                scope, receive, capture
            )
        finally:
            entry = {
                "event": "http_request",
                "requestId": request_id,
                "environment": self.settings.environment,
                "status": status,
                "outcome": outcome,
                "durationMs": round((perf_counter() - started) * 1000, 2),
            }
            logger.log(logging.ERROR if status >= 500 else logging.INFO, json.dumps(entry))
