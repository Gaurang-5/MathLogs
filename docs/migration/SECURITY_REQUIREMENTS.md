# Security requirements

Preserve tenant boundaries at every resource lookup and mutation. Resolve actors from verified credentials and durable account/session state. Scope queries by institute and relevant teacher, active enrollment, batch or learner grants. Reauthorize when replaying receipts, reading published resources, applying prior marks, issuing signed URLs and resuming support sessions. Record actor, target, audit event and correlation ID in the transaction where required.

| Surface | Validation and gate |
| --- | --- |
| Phase 0.5 and exams | Verify the reviewed marks service on an authorized fixture/staging cohort. Include ownerless examinations and adjacent test visibility, updates/deletes, reports, notifications, QR lookup, fresh vs historical marks, and audit rollback. |
| Tenants and sessions | Positive and cross-institute cases for every actor/resource kind. Expired, revoked and stale-role sessions, concurrent refresh, OTP replay restrictions, and clear student/admin token separation. |
| Finance and providers | Verify raw Razorpay signature and replay protection with controlled fixtures. Preserve transactional fee, balance, subscription and quiz-credit invariants. Verify one side-effect owner and unauthorized report/payment/evidence access tests. |
| Private assets and AI | Explicit file validation and bounded reads. Keep private bucket paths, consent, allowed institutes, publication eligibility, citations, deletion, no-store responses and approved data sent to provider. Re-test expired/stale links and revoked enrollment. |
| Edge and operations | Strict CORS/allowed-header behavior, trusted proxy rules, request limits, safe method/path ownership, replay keys, structured logs stripped of identifying and credential material, least privilege and secret isolation. |

Use negative authorization fixtures at the API and service layer around role, ownership and tenant contexts. Replace environment secrets with fixture-only values and mock financial and messaging providers. Keep Sentry PII controls and authorization-aware observability. Treat unresolved high-severity findings as blockers to route transfer. [Phase 2.5 readiness](../ai-transformation/PHASE_2_5_READINESS.md) · [AI security architecture](../ai-transformation/SECURITY_ARCHITECTURE.md) · [Auth plan](AUTHENTICATION_COMPATIBILITY.md)
