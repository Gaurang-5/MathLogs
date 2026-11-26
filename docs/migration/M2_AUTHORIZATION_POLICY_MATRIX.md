# M2A authorization policy matrix

Resolve authenticated identity first, then reread authoritative role, state and membership for the operation. For tenant-owned rows, use an institute-scoped database predicate, then check the applicable owner, enrollment, batch or publication rule. A supplied tenant ID is a selector within established authority. A nullable teacher owner never grants access by itself. Use named exceptions for public/global resources and narrowly scoped support access.

| Actor or state | Proposed policy | Required synthetic assertions |
| --- | --- | --- |
| Super admin | Explicit global policy only. Sensitive operations need durable security state and action-bound reauth. | Current role, expired/replayed/wrong-action challenge, explicit tenant target, no automatic access to learner or finance routes. |
| Institute admin | Current membership, active institute and domain permission, followed by same-institute resource lookup. | Own vs other tenant, delayed role changes, revoked membership and suspension. |
| Teacher | Same-institute relationship plus assigned resource, eligible batch or explicitly permitted institute-level access. | Other teacher, other tenant, nullable owner, revoked batch access, stale token. |
| Student | Portal purpose, same tenant/student and current qualifying enrollment. Scope row and selected batch. | Guest isolation, ended/other batch, mismatched tenant, inactive student and an active assessment. |
| Parent contact | Phone proof may lead to a selected student in the portal. Public status/payment flows remain separately bounded capabilities. | Two institutes with same synthetic phone, sibling selection, contact changed, no independent parent-wide grant. |
| Support actor | Current super-admin plus durable scoped support session, audit and explicit mutation allowlist. | Ended/revoked/mismatched tenant, restricted auth/billing/delete action and separate actor attribution. |
| Fee collector | Current institute, eligible enrollment and fee mode plus explicit permission in the installment's batch. | Negative other-batch and cross-institute cases, including a student with multiple enrollments. Policy sign-off with integration owner. |
| Learning/Copilot | Current institute/batch, approved publication and exact revision, rights and assessment policy. | Withdrawn/replaced revision, ended enrollment, unauthorized question metadata, guest token and active assessment. |

Phase 0.5's mark writer ties teacher, institute, assessment and learner together and handles historical mark corrections under explicit rules. Keep ownerless tests institution-scoped and inaccessible when scope is unknown. Reauthorize replay and private asset access. Existing AI flags and rights restrictions persist. The integration reviewer owns schema coordination and must review any changes to shared contracts with AI before a later implementation. [Exam and learning guidance](../ai-transformation/SECURITY_ARCHITECTURE.md) · [Question intelligence safeguards](../ai-transformation/QUESTION_INTELLIGENCE_SECURITY.md)
