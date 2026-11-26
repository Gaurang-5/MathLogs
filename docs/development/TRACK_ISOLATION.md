# Development track isolation

This is an unfinished local recovery checkpoint, not a release. No feature work resumes automatically.

| Track | Branch | Worktree | Ports |
| --- | --- | --- | --- |
| Recovery | codex/recovery-20261126 | /Users/gaurangbhatia/Projects/MathLogs-Recovery-20261126 | No application runtime |
| AI | feature/ai-intelligence | /Users/gaurangbhatia/Projects/MathLogs-AI | Web 5174, Express 3002, PostgreSQL 55462 |
| Backend | migration/python-backend | /Users/gaurangbhatia/Projects/MathLogs-Backend | FastAPI 8001, PostgreSQL 55463 |
| Integration | develop | /Users/gaurangbhatia/Projects/MathLogs-Integration | Web 5175, Express 3003, FastAPI 8002, PostgreSQL 55464 |
| Mobile (paused) | codex/expo-app | /Users/gaurangbhatia/Projects/MathLogs | Expo 8081, Express 3001, PostgreSQL 55461 reserved |

## Ownership and coordination

AI owns AI features, research and transformation documents. Backend owns Python migration and its tests. Mobile owns mobile source, pending separate reconciliation approval. Integration owns compatibility validation. Each session writes only in its assigned worktree.

Before implementation report worktree, branch, commit, approved phase, intended files, shared dependencies and schema needs. After each phase report changed files, actual tests, blockers, API/schema changes, integration dependencies and suggested commit.

The founder or explicitly designated integration reviewer is the sole schema coordinator. Prisma remains the only migration authority. Do not introduce Alembic history, modify historical migrations, push, merge or deploy automatically. Schema, API contracts, authentication, shared routes, root dependencies and environment contracts require coordination.

## Runtime isolation

Private runtime configuration and database clusters live outside Git under /Users/gaurangbhatia/Projects/MathLogs-Recovery-Storage-20261126/runtimes/. Each track has separate database data, private Unix socket, temporary directory, test storage and environment file. No production environment file is copied. Provider credentials are absent; existing feature gates remain disabled. Source environment files only into dedicated processes with an otherwise clean environment. PostgreSQL listens only on private Unix sockets. Identical database names across separate clusters do not share data.

Install dependencies independently when feature work is authorized: npm ci in client, server and mobile as applicable; uv sync --frozen in backend with Python 3.13. Dependency-free source checks do not prove these fresh installations or full application builds pass. Never symlink a writable virtual environment or node_modules between tracks.

## Research artifacts

Original research weights and checkpoints remain untouched. The full private recovery archive and verification tree preserve them. Large weights are intentionally absent from source-only worktrees. Use explicit artifact paths and verify their recorded SHA-256 before research runs. Original paths: /Users/gaurangbhatia/Projects/MathLogs/research/handwriting/assets, /Users/gaurangbhatia/Projects/MathLogs/research/handwriting/checkpoints and /private/tmp/mathlogs-retrieval-models-4c. The private preservation manifest records file hashes; the verified archive is the recovery source if temporary paths disappear. Do not move originals or train during isolation.

## Mobile reconciliation plan (separate approval required)

Keep the original checkout on codex/expo-app with its existing changes. After reviewing this checkpoint, compare its mobile tree and shared contracts against the original snapshot, classify any remaining mobile-only changes, and propose a precise commit or patch sequence. Obtain approval before applying that sequence. Do not reset, clean, overwrite, switch or silently mark the original checkout isolated.

## Preservation and privacy

The protected archive is a local recovery copy, not an off-device disaster-recovery backup. Private operational reports, screenshots, credentials, generated analyses and research checkpoint binaries stay outside the checkpoint. An operational student inspection script is excluded. Two test fixture phone literals are anonymized only in this recovery tree; originals remain in protected storage. The private inclusion/exclusion manifest records the precise scope.

Codex turn-diff drift is accepted only within refs/codex/turn-diffs after verifying source, user refs, stashes, indexes and objects. Two retired refs pointed to the same preserved tree object; neither was reachable from user branch/stash history. The archive retains the unique tree and its object closure. This exception does not cover other Git namespaces.
