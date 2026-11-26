-- Disposable Phase 5B fixture only. Not a production migration.
CREATE SCHEMA IF NOT EXISTS question_preview;
CREATE TABLE IF NOT EXISTS question_preview.review (
 scope text NOT NULL, question_id text NOT NULL, revision text NOT NULL,
 version integer NOT NULL, decision jsonb NOT NULL, suggestions jsonb NOT NULL,
 PRIMARY KEY(scope,question_id,revision)
);
CREATE TABLE IF NOT EXISTS question_preview.audit (
 scope text NOT NULL, question_id text NOT NULL, revision text NOT NULL,
 version integer NOT NULL, decision jsonb NOT NULL, suggestions jsonb NOT NULL,
 PRIMARY KEY(scope,question_id,revision,version)
);
