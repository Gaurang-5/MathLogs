# Target architecture

Keep one FastAPI application with explicit domain ownership and one PostgreSQL database. Put request validation and wire aliases at the API boundary. Put authorization and transaction scope in application services. Use SQLAlchemy domain repositories for scoped access and explicit SQL where an existing PostgreSQL contract calls for it. Provider adapters own translation, retries, timeouts and sanitized telemetry. Workers use domain services and durable PostgreSQL job state.

```text
client/ and mobile/ -> existing API origin -> route ownership -> server/ or backend/
                                                                 |
                                                      existing PostgreSQL
                                    provider adapters -> R2, Razorpay, Gemini, messaging
busy or durable jobs -> one assigned worker per queue -> domain application services
```

Use `backend/app/main.py` plus `core/`, `database/`, `api/`, and `domains/` as policies and routes arrive. Start each implemented domain with its practical route/schema/service/repository boundaries. Add `integrations/` and `workers/` as needed. Keep `backend/tests/`, `pyproject.toml` and `uv.lock` with the backend. Create `backend/migrations/` when the baseline has reviewed schema evidence. Add `native/` with CMake, bindings and native tests only after a workload qualifies. Keep research, frontends and historical Prisma migrations at their existing paths.

In coexistence, Express owns the external API, raw payment hooks and the SPA. A later routing switch moves explicit method/path pairs together with their required authentication and side effects. Preserve business-domain compatibility at the database and wire boundaries. Keep independent provider credentials and safe storage prefixes in isolated environments and bound process memory, upload bodies, concurrent requests and outbound HTTP deadlines. Use awaitable repos and providers on async routes, bounded thread/process execution for blocking libraries, and durable workers where the contract requires them.

Future assessment intelligence, question bank, knowledge tracing, adaptive learning, teacher-assisted grading, unified Copilot, forecasting and business intelligence can use versioned inference and evidence interfaces. Keep dataset/model provenance, evaluation gates and production permissions explicit. [AI migration](AI_MODULE_MIGRATION_PLAN.md) · [Deployment design](DEPLOYMENT_STRATEGY.md)
