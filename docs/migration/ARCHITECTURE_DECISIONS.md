# Architecture decisions

| Decision | Reason | Revisit when |
| --- | --- | --- |
| Python 3.13, FastAPI, modular monolith | Founder maintainability, compatible ASGI/schema tooling and a direct path to Python research reuse. | Linux build or platform compatibility disproves a pin. |
| Keep PostgreSQL and its installed invariants | Existing application data, monetary semantics, FTS and operational triggers are contractual. | A specific additive schema change passes compatibility review. |
| Prisma is the sole release migration authority throughout coexistence | Existing scripts and release automation already depend on its revision history. | Catalog and data parity, migration/restore tests and approved Alembic handover. |
| Preserve web, Expo and same-origin API contracts | Installed clients can lag and mobile retries carry existing token and idempotency protocols. | A versioned client migration has been planned and approved. |
| One writer per operation and one owner per queue | Prevent duplicate financial, messaging and storage effects. | Ownership switches with rehearsed drain, rollback and audit. |
| Use restricted fixture modes for AI and preserve lexical retrieval | Existing release decisions and the measured benchmark gates define scope. | Approved new evaluation evidence changes a specific gate. |
| C++20 behind a narrow Python boundary when measured | Deploying and maintaining native code has a higher fixed cost than improving query shape or using vetted Python libraries. | A representative profile and prototype show a meaningful end-to-end gain. |
| Retain current hosting initially | Keeps DNS, data and delivery risk manageable while build and routing options are evaluated. | Staging evidence or material cost/reliability constraints justify a change. |

Reuse database SQL, schema and identifiers, fixtures and research, product policies as behavioral specs, document assets and client applications. Rewrite Express validation, middleware, business services, provider adapters and eventually worker implementations in their assigned phases. Use compatibility adapters for JWT/bcrypt, datetime and money, idempotency, PDF/file output, Gemini and Razorpay raw-body verification. Model hosted service status, production release approval and billing-rule changes as separate decisions.
