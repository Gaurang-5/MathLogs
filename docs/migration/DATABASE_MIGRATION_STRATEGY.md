# Database preservation and migration authority

## M1 verified foundation

The M1 disposable PostgreSQL 16.10 fixture replayed 38 migrations and verified their SHA-256 ledger checksums. Catalog comparison verifies four read projections and inventories all 84 public tables. The five M0 discrepancies reproduce unchanged and are excluded from runtime mapping/grants/writes; see [M1 schema parity](M1_SCHEMA_PARITY_REPORT.md). No existing database, historical migration, Prisma model or SQL-only FTS object was changed. Prisma remains the only active schema authority. Alembic was not configured or stamped. New migrations from the AI track require rerunning this check before accepting a later snapshot.

Prisma 5.22 applied 38 migration directories through `20261125130000_youtube_connector` to a fresh UTF-8 PostgreSQL 16.10 database. A separate historical SQL file is present and is outside Prisma's deploy sequence. A custom-format backup restored into a second local UTF-8 database and matched the normalized schema and migration-ledger rows. The clone contained no production data. [Migration history and checksums](evidence/migration-history.csv)

| Live catalog inventory from the isolated database | Entries |
| --- | ---: |
| [Relations](evidence/schema-relations.csv) | 84 |
| [Columns and defaults](evidence/schema-columns.csv) | 915 |
| [Constraints](evidence/schema-constraints.csv) | 224 |
| [Indexes](evidence/schema-indexes.csv) | 311 |
| [Enum values](evidence/schema-enums.csv) | 49 across 13 types |
| [User triggers](evidence/schema-triggers.csv) | 7 |
| [Public functions](evidence/schema-functions.csv) | 10 |
| [Installed extensions](evidence/schema-extensions.csv) | 1 |

The [Prisma comparison](evidence/prisma-diff.txt) reported differences at five tables. The live replay has `FeeRecord.studentId` with deletion restricted, whereas the Prisma schema declares cascade. `LearningRevision` and `LearningSegment` carry generated `searchVector` columns and GIN indexes in migration SQL. `PlanSubscription` and `PlanSubscriptionCharge` have database defaults for `updatedAt`. The charge has a different unique index name. The replay also holds trigger and function definitions beyond a Prisma schema comparison. Review and preserve the existing invariants rather than applying the generated diff.

Map touched tables against catalog names and types, including quoted camelCase, existing textual UUID identifiers, enum labels, timestamps without timezone and their effective UTC conventions, nullable keys, JSONB and existing numeric precision. The Prisma models use floating-point columns in several fee paths and integer paise in billing. Match storage and external rounding before proposing a domain change. Preserve explicit absent/null behavior, server-side defaults, partial indexes, balance triggers, durable audit constraints and generated search fields.

M0 verified SQLAlchemy reflection. Authored model comparison belongs to M1 and later domain phases. Build a metadata-vs-catalog diff for managed tables plus explicit SQL checks for functions, triggers, generated columns, constraints, indexes, defaults and extensions. Preserve existing operations and legacy-compatible DDL throughout coexistence. Use least-privilege app roles with DDL executed separately by the Prisma release process.

Prepare an Alembic baseline operation once the schema fingerprint and data invariants are reviewed. For a fresh database, replay the approved Prisma history to the baseline or use a checked equivalent bootstrap that reproduces its SQL behavior. For existing databases, prove migration ledger, normalized catalog and agreed data invariants with read-only checks before recording the Alembic revision. Rehearse both sequences and subsequent additive evolution on isolated data. Review generated SQL by hand. At approved transfer, disable Prisma release migration execution before assigning Alembic execution. Keep historical migrations and a backward-compatible database for the rollback window. [Alembic comparison limits](https://alembic.sqlalchemy.org/en/latest/autogenerate.html)
