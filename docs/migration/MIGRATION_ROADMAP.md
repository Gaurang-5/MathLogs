# Migration roadmap

| Phase | Scope | Exit evidence |
| --- | --- | --- |
| M0 Audit and architecture | Local source, route, schema and dependency baseline. Risk and ownership decisions. | Inventory, isolated probes, reports and explicit M1 decision. |
| M1 Python foundation | Isolated FastAPI, uv, validated settings, logging, health, SQLAlchemy mappings, test harness and local CI. | Reproducible Python 3.13 Linux build, health/OpenAPI/real PostgreSQL checks and no application-route or DDL ownership transfer. |
| M2 Auth and authorization | Admin/student auth, refresh, membership, super-admin/support, invite and tenant safeguards. | Old/new token and bcrypt fixtures, role matrix, browser/Expo refresh, concurrent/revoked sessions. |
| M3 Core educational operations | Institutes, batches, students, admissions, enrollments and public operational workflows. | Identifier, relationship, tenant, pagination, PDF/QR and client contract parity. |
| M4 Assessments | Exams, marks, reports, quizzes/submissions/analytics and existing quiz/OCR behavior. | Ownerless exam regression, offline replay, audit, quiz timing and mocked AI/OCR contracts. |
| M5 Financial | Fees, invoices, billing, trials, credits, payments, reconciliation, Razorpay. | Exact amounts, signed raw-hook and duplicate/out-of-order events, transactional ledgers and financial reconciliation. |
| M6 Providers and workers | R2, WhatsApp, SMTP, timer/queue ownership and monitoring. | Provider fixtures, private asset staging, concurrent claims and drain/recovery rehearsal. |
| M7 AI | Library, fixture YouTube, structured retrieval and evidence-only Copilot. | Existing gates, 240-query evaluation, approved resource provenance and citation/tenant checks. |
| M8 Full verification | API, DB consistency, web and Expo, authorization, load, worker reliability, staging and rollback. | [Acceptance criteria](ACCEPTANCE_CRITERIA.md) verified with dated artifacts. |
| M9 Controlled cutover | Transfer route and queue ownership in approved cohorts. | Explicit production approval, reversible rollout, backup and operational monitoring. |
| M10 Legacy retirement | Archive legacy contracts and migrate final DDL authority. | Successful cutover, agreed observation period, separate retirement approval and reviewed Alembic transition. |

Work in an isolated branch or worktree based on a reviewed snapshot that includes intended local AI changes. Preserve active development during M0. Keep Prisma as sole migration executor until separately approved, and use one writer and one delivery owner for each operation. See the [route registry](evidence/api-endpoints.csv) for initial serving ownership. Existing synthetic AI and research work can proceed within its current approved scope.
