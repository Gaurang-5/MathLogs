# M1 security and compatibility validation

No production database, real payment, live Gemini/YouTube, notification delivery or telemetry operation was performed. The runtime exposes only operational endpoints and cannot load application business routes. Synthetic test writes use the isolated fixture owner. The existing TypeScript backend and AI feature gates remain unchanged.

## Foundation checks

Nine pytest groups pass with zero skips. Five cover settings, lifecycle, endpoints, errors/limits/CORS, dependency replacement and wire contracts; four cover actual PostgreSQL schema, pool behavior, identity/readiness and synthetic transactions. They test missing settings, production rejection, unauthorized staging, unsafe sockets/origins/libpq overrides, marker mismatch, sanitized failures, shutdown, request correlation, body limits, deadlines, 404/405/422/500/503/504 behavior, transaction commits/rollback, FK/unique enforcement, nullable/default/enum values, timestamps, numeric precision, connection reuse and concurrency. Sensitive columns and fee tables are denied even through raw SQL. Ruff and strict mypy pass.

HTTP logs contain only event, generated or valid UUIDv4 correlation ID, environment, status, outcome and duration. Headers, paths, query strings, bodies, exception text and connection details are omitted. Uvicorn access logging is off. Explicit Pydantic responses prevent automatic ORM disclosure. Validation and exceptions return fixed messages, not raw inputs or traces. Native FastAPI telemetry is disabled even if automatic configuration is requested through the environment. No Sentry SDK/exporter is configured. A future Sentry adapter must accept only these allowlisted fields, disable PII/request capture and remain off until separately authorized.

CORS is denied by default. The CLI binds loopback, bounds concurrency/backlog/keepalive and shutdown, while ASGI middleware bounds buffered body bytes and total request time. These are foundation limits, not a substitute for authentication, proxy controls or endpoint-specific upload limits in later phases.

## Two fee test failures

The unchanged `server/tests/feeSecurity.test.ts` reproduces seven passes and two failures under Node 22.23.5. The failing positive cases expect 200 and receive 403: a valid global installment and a payment across multiple active enrollments. The helper constructs enrollment rows without `feeDecision`. `payInstallment` now requires `feeDecision === 'LEGACY'` for the after-join branch. The explicit-enrollment migration makes that real column non-null with a LEGACY default.

The reproducible control copies the test to a temporary directory, resolves source imports to their original files, and adds only `feeDecision: 'LEGACY'` to the fictional enrollment fixture. All nine tests then pass, with assertions unchanged. This identifies fixture drift, not proof of an authorization bypass or a reason to weaken the controller. The original test remains unfixed and its two failures remain tracked. Submit a separate reviewed fixture correction with explicit tests for other fee decisions.

A separate source concern remains: the controller checks ownership of any active enrollment before checking the requested installment against any enrollment. The route is registered at `/fees/pay-installment`. Whether an institute teacher may collect across another teacher's batches needs a written policy and negative route-level tests. Treat this as a potentially high-impact tenant/batch authorization review before M5, not a demonstrated exploit from these two failures. Do not copy the predicate into Python. No full legacy security certification is claimed.

## 135 versus 136 frontend diagnostics

Recovered Phase 4C and 4D logs each contain 135 diagnostics. Current and M0 runs contain 136. Comparing file/code/message while ignoring shifted line numbers identifies one additional diagnostic: `vite.config.ts`, TS2769, because `defineConfig` imported from `vite` rejects the `test` property. This is a configuration-typing mismatch in an already checked file. The historical logs alone do not establish which source or dependency change first caused it; no immutable historical checkout was available for attribution.

The final M1 run retains the same 136 file/code/message diagnostics as M0. Seven diagnostics in `ManualQuizModal.tsx` moved by one line during parallel work, with unchanged messages. No new diagnostic identity was introduced. M1 changed no frontend files. No unrelated frontend errors were fixed.

## Gemini compatibility

Receipt OCR still requests `gemini-2.5-flash` with JSON schema, temperature 0.1 and JPEG MIME. Quiz generation uses `gemini-3-flash-preview` with the existing `gemini-2.5-flash` fallback. Model identifiers were not changed.

The existing three Gemini tests pass using synthetic request capture, schema validation, fallback behavior and mocked responses. `backend/scripts/receipt_fixture.cjs` adds an offline receipt adapter capture using fictional JSON and synthetic bytes, with global fetch blocked. It verifies the amount/date/sender/UPI schema and existing confidence behavior. These are adapter contracts, not OCR quality or live provider compatibility. The receipt adapter labels input as JPEG even when its caller may supply another supported format; include actual JPEG/PNG/WebP inputs in the later authorized evaluation rather than silently changing MIME behavior in M1.

Run `M1_NODE=/path/to/node22 uv run --locked python -m scripts.legacy_checks` from `backend/`. For future authorized live evaluation, use a separate provider project and key, synthetic receipt images containing known amounts/dates and no personal/payment data, and the existing quiz text/PDF fixtures. Compare current identifiers against an explicitly selected supported candidate, preserving and separately testing schema/temperature changes. Record request hashes, returned model version, status, latency, token counts, extraction accuracy, JSON validity, quiz answer grounding and cost. Include blank/ambiguous receipts, malformed JSON, timeout and 429 handling. Receipt results must never create or approve a payment.

The existing `server/scripts/geminiCompatibility.ts` supports offline capture and a guarded live quiz/sticker evaluation; it does not cover live receipt evaluation. Do not invoke its live mode without approval. Google's [deprecation schedule](https://ai.google.dev/gemini-api/docs/deprecations) is the authority for the reported transition. Mock success does not clear that independent time-sensitive release gate. Production AI, generative tutoring and semantic retrieval remain disabled under their existing phase decisions.
