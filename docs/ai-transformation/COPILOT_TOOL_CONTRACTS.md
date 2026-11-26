# Student Copilot V1 contracts

The web client posts to `/api/student-portal/intelligence/v1/copilot/query` with the full student portal bearer token. The strict JSON body takes a 2–280 character query and optional conversation UUID, syllabus UUID and selected chapter/exercise pair. A location requires a syllabus. A new request without a conversation ID starts fresh. The browser never submits prior assistant messages. See the exported [JSON Schemas](../../research/copilot/contracts.json) for the request, plan, tool group and response. Runtime validation also checks location consistency and control characters.

Each tool accepts the same bounded search text, optional selected syllabus/location and parsed curriculum dimensions. Only the adapter can supply the student principal and approved revision set. Output is one validated group containing a status, up to five cited cards and up to twelve authorized ambiguity choices. Evidence carries resource and immutable revision IDs, title, source category, curriculum and a literal excerpt. Optional fields hold a source page, teacher-entered video ID and verified cue in seconds. An absent cue stays absent.

| Tool | Selection and behavior |
|---|---|
| searchVideos | Retrieve eligible video, transcript or annotation records with independently approved provenance. |
| searchDocuments | PDF requests filter to PDFs. Notes requests use note and text resources. |
| searchEducationalResources | Use lexical text and concepts under current curriculum constraints. |
| findExercise | Match the normalized exercise, preserving chapter and textbook constraints. |
| findQuestion | Add the question number to the structured match. Offer a choice if multiple authorized locations fit. |
| findApprovedPracticeQuestions | Intersect published practice material with the separately approved practice revision list. For a numbered follow-up, resolve the authorized source topic first. Return matching practice in the same syllabus and chapter. |
| resolveCurriculumContext | Request a textbook, edition or exercise. An ambiguous numbered lookup may also offer choices found by its own authorized tool. |

The planner can ask for two tools. Anchored practice can add a subordinate source lookup. The database adapter uses a 2-second statement deadline, 1-second transaction acquisition bound and 4.5-second transaction deadline. Planner timeout is 1.5 seconds with four concurrent subprocesses. HTTP failures include 401 for invalid identity, 403 for ended enrollment, 404 for unavailable features or conversations, 422 for malformed requests, 429 for throttling and 503 for unavailable planning or invalid source projections. Other database failures use the library's generic 500 response. Partial, related, ambiguous and no-match outcomes are normal responses. A failed transaction returns no cards.

## Future generation contract

A future provider would implement `generate({capability, authorizedPassages, locale, schemaVersion, deadline}) -> {claims:[{text, passageIds}], refusal?}`. Passage IDs must be opaque and selected for the current turn. Each claim needs authorized supporting evidence. The caller must validate structured output and recheck support and current grants. Enabling any capability requires specific provider, content-processing and educational quality approval. V1 has no generator implementation, model credentials, provider selector or generation endpoint. The evidence-only projection remains the fallback.
