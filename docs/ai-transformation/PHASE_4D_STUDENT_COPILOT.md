# Phase 4D Student Copilot V1

Students can ask for a lecture, notes, an exercise, a question or approved practice in English, Hindi or Hinglish. They can specify a book or edition, choose among ambiguous locations, ask a follow-up or reset the conversation. Each result identifies an authorized source. Printed page references and teacher-confirmed lecture cues appear when available. The interface displays literal excerpts, identifies related and partial matches and labels its fictional corpus. Feedback lasts one turn.

The feature runs locally on the existing student resource page. A framework-independent Python planner selects read tools. A small Express route delegates to an application service that reuses Phase 4C parsing, PostgreSQL retrieval and current student grants. Production activation is rejected on the server. The application has no database migration, external inference dependency or new player. [Contracts](COPILOT_TOOL_CONTRACTS.md) · [Portability assessment](COPILOT_BACKEND_PORTABILITY.md) · [Security review](COPILOT_SECURITY_REVIEW.md).

## Running and rolling back

Use the [local fixture instructions](../../research/copilot/README.md) for installation and tests. To exercise the web interface on an isolated installation, use a fictional institute with an active student portal enrollment. Include the compiled server or source tree and the repository-relative Python planner in the same installation. Put Python 3 on the server PATH. Use the existing local server and Vite startup commands.

1. Set the nonproduction runtime to development, test or staging. Enable the existing library and retrieval server flags. Include the fictional institute UUID in both existing allowlists.
2. Enable `COPILOT_FIXTURE_ENABLED`, list that institute in `COPILOT_FIXTURE_INSTITUTES` and list reviewed fictional revision UUIDs in `COPILOT_FIXTURE_REVISIONS`. Add only approved practice revisions to `COPILOT_PRACTICE_REVISIONS`. An empty revision list yields no evidence.
3. Build the client with `VITE_LEARNING_LIBRARY_ENABLED=true`, `VITE_LEARNING_RETRIEVAL_ENABLED=true` and `VITE_COPILOT_FIXTURE_ENABLED=true`. Sign in as the enrolled fictional student and open Learning resources. Test an exact match, a wrong edition and enrollment revocation on the fixture.
4. To roll back, turn off the server Copilot flag and restart all instances. This also clears conversation handles. Remove the client flag and rebuild. The existing library and direct search have their own switches.

## Verification and release decisions

Local verification passed 41 server checks (24 Copilot, retrieval and library checks plus 9 Phase 4A and 8 Phase 4B database checks), 48 client tests and 4 Python tests. Server TypeScript, targeted client lint and the enabled web build passed. The full client application type check reproduced the same 135 pre-existing diagnostics byte-for-byte. The 108 orchestration scenarios all completed as expected. The separate retrieval replay reproduced direct search on 240 queries and missed the per-language release target. See the [evaluation report](COPILOT_EVALUATION_REPORT.md). The run used no staging host, production records or live provider credentials.

| Scope | Decision | Remaining condition |
|---|---|---|
| A. Evidence-only authorized staging | CONDITIONAL GO | Identify the isolated staging host, approve its synthetic manifest, verify telemetry and retention, and repeat portal, revocation and rollback checks there. |
| B. Generative tutoring | NO-GO | Provider and content-processing approval, independent grounding evaluation and safe fallback testing. |
| C. Production semantic retrieval | NO-GO | Phase 4C thresholds and independent multilingual judgments remain open. |
| D. Live YouTube | NO-GO | Phase 4B channel, policy, transport, playback and staging gates remain open. |
| E. Phase 5 Question Bank Intelligence | CONDITIONAL GO for separately reviewed synthetic, read-only development | Agree the question rights, assessment embargo and independent evaluation plan before starting. |

## Files in this phase

- Server route and configuration: `server/.env.example`, `server/src/routes/learningLibraryRoutes.ts`.
- Library services: `server/src/services/learning/retrieval.ts` and `intelligence/{copilot,copilotContract,evidence,service}.ts` under the same learning directory.
- Server verification: `server/tests/studentCopilot.postgres.test.ts`, `server/scripts/benchmarkCopilot.ts`, `server/scripts/benchmarkRetrieval.ts` (fixture ordering).
- Student client: `client/src/pages/{StudentResources.tsx,LearningLibrary.test.tsx}` and `client/src/features/learning-library/{StudentCopilot.tsx,api.ts}`.
- Research: `research/copilot/{README.md,core.py,test_core.py,protocol.json,contracts.json,scenarios.py,scenarios.json,summarize.py}`.
- Documentation: this report, the tool contracts, evaluation, security and portability reports, `evidence/phase-4d-local-results.json` and the transformation progress tracker.

Suggested commit: `feat: add fixture-gated evidence-only student copilot`.
