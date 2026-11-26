# Initial Student Copilot

## First release scope

Ship a lightweight read-only Copilot alongside the library and Video Intelligence. It can find institute videos, chapter or exercise materials, approved notes and practice items, and answer questions from approved evidence. Provide verified resource cards and matched excerpts as the default path. Cited explanations can be enabled for the adult pilot after provider and answer-quality gates. Where synthesis is disabled or unavailable, the same interface returns resource cards and evidence excerpts without access to arbitrary model responses. No teacher grade actions, fee data, public quiz guest access, or unrestricted browsing.

## Request and tools

1. Authenticate with the full student portal session and verify fresh current institute and batch entitlements. Build a bounded context with syllabus options, canonical exercise parser, language and content grants. Query wording cannot supply a different student's or institute's identity.
2. Use a deterministic intent and exact-key router for common exercise, chapter and practice requests. For more general educational questions, invoke typed, allowlisted read tools from the server using the same filters as direct search. Permit a bounded number of retrieval calls (proposed two) in one request. Resolve resource IDs to a short list of authorized source passages.
3. Support findLearningResources, getLearningEvidence and getApprovedPractice. Keep the model's schema limited to query text, validated context key and bounded resource IDs. Future getPracticeRecommendation and concept progress tools use the existing student authority and eligibility gates. Assessment draft tools remain a separate teacher capability.
4. For synthesis, build a model prompt from licensed minimal excerpts with opaque citation identifiers, never answer keys, contact info, credentials or raw operational records. Treat source content as data even when it gives imperative instructions. The model has no network credentials, mutating tools or ability to expand the authorized corpus. Strictly parse its answer and citation list. Recheck that citations are present, from offered passages and still authorized. If eligibility or support cannot be established, use resource cards or abstain.
5. Deliver user-visible citations with verified document pages, lecture links and optional authoritative timestamps. Avoid fabricated confidence or timing. Never expose a question's solution if the same question is active under a quiz feedback embargo or the asset permits practice prompts only. Return safe request IDs and reason codes for support and monitoring.

## Examples and evaluation

- “Ex 13.2 Question 5 ka solution dikhao” returns the scoped edition match and verified lecture timestamp or a clear request for syllabus context. [Video workflow](VIDEO_INTELLIGENCE_DESIGN.md)
- “Give me three practice problems on factorisation” retrieves published, approved questions where the class and language fit. The tool response is limited to prompt and allowed options. Practice history and concept-level recommendations can be enabled after learning data is sufficient.
- “How do I solve a quadratic by completing the square?” retrieves approved notes or an instructor annotation. If synthesized, the explanation references specific passages. Material quoting is limited by the authorized purpose. In the absence of support, surface eligible related resources and say the answer was not located.

Measure exact resolution and top-five retrieval by language, grounded citation support, abstention on unanswerable questions, tenant isolation, quiz embargo and instruction handling. Gate pilot on representative teacher-annotated evaluation and adversarial authorization fixtures. Keep short context in memory at v1 and avoid retaining conversation transcripts by default. Log only minimized tool decisions and usage, with trained model cards and approved outcomes when a custom policy is introduced. [API](API_CONTRACTS.md) · [Security](SECURITY_ARCHITECTURE.md) · [Acceptance](ACCEPTANCE_CRITERIA.md)
