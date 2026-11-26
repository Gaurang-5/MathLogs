# Phase 5 question intelligence

Implemented a synthetic research workspace and a fixture-only teacher review/practice preview. Phase 5A documented rights and assessment restrictions before experiments. Existing question ownership evidence was insufficient for expanded processing, so the preview accepts only newly authored fictional content. The Python migration remains at documented M0 audit status in the inspected checkout. Prisma retains migration authority; this phase adds no migration.

The teacher question picker exposes ten fictional prompts with classification suggestions, editable concepts, chapter, difficulty and cognitive level, possible formatting duplicates and restricted/practice/withdrawn review states. Student Copilot has a separate approved-practice lookup using current enrollment and batch authorization. It supports lexical, exercise, objective and difficulty filters. Reviews are process-local and disappear on restart. This is a single-process local demonstration, with production and staging environments rejected by its server gate.

Framework-independent Python modules implement normalization, bounded polynomial comparison, classification and relationship lookups. The benchmark has 420 prompts, 35 underlying structures and grouped held-out evaluation. Neural heads and classical models remain research-only. Full metrics, uncertainty, pair curves and hardware measurements are in evidence/phase-5-local-results.json. No external inference charges were incurred.

Verification passed 30 server checks covering the new real HTTP path, Copilot, retrieval, quiz job ownership and examination authorization, eight client tests including the teacher review conflict path, five Python tests, server TypeScript and the enabled client build. Client compilation reported 135 existing diagnostics with no errors in the new components. Visual viewport checks and student practice interaction tests remain incomplete. Staging was unavailable.

| Component | Decision |
|---|---|
| Teacher-reviewed suggestions | CONDITIONAL GO for local fictional preview; durable review/audit and independent teacher evaluation remain open |
| Automated concepts | NO-GO; measured concept F1 misses the threshold |
| Difficulty and Bloom classification | NO-GO; labels and measured agreement are inadequate |
| Duplicate detection | CONDITIONAL GO for exact-format suggestions reviewed by a teacher; semantic duplicate decisions remain research-only |
| Approved practice | CONDITIONAL GO for isolated fixture preview; real question rights, revision lifecycle and staging remain open |
| Phase 6 | NO-GO for implementation until this phase is reviewed and approved question rights and metadata are available |
| Production | NO-GO |

Changed files comprise research/question_bank/, server/src/services/questionIntelligence/, server/tests/questionIntelligence.postgres.test.ts, server/src/routes/learningLibraryRoutes.ts, server/.env.example, client/src/features/question-intelligence/, client/src/components/ManualQuizModal.tsx, client/src/features/learning-library/StudentCopilot.tsx, this report and the seven supporting question/research documents, evidence and tracker. Installation, benchmark and rollback instructions are in research/question_bank/README.md. The canonical representation and migration boundary are documented in QUESTION_REPRESENTATION.md.

Suggested commit message: `feat: add synthetic question intelligence research and review preview`.
