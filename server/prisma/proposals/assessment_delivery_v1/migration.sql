-- Integration review only. Apply atomically after the exact fixture and writer role are approved.
BEGIN;

-- CreateTable
CREATE TABLE "AssessmentDeliveryPublication" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "sourceDraftVersion" INTEGER NOT NULL,
    "manifest" JSONB NOT NULL,
    "manifestSha" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AssessmentDeliveryPublication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentDeliveryCurrentPublication" (
    "quizId" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,

    CONSTRAINT "AssessmentDeliveryCurrentPublication_pkey" PRIMARY KEY ("quizId")
);

-- CreateTable
CREATE TABLE "AssessmentDeliveryAttempt" (
    "submissionId" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "manifestSha" TEXT NOT NULL,
    "deadline" TIMESTAMPTZ(3) NOT NULL,
    "answerRevision" INTEGER NOT NULL DEFAULT 0,
    "writerGeneration" INTEGER NOT NULL DEFAULT 1,
    "writerKeySha" TEXT NOT NULL,

    CONSTRAINT "AssessmentDeliveryAttempt_pkey" PRIMARY KEY ("submissionId")
);

-- CreateTable
CREATE TABLE "AssessmentDeliveryAnswerRevision" (
    "submissionId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "answers" JSONB NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AssessmentDeliveryAnswerRevision_pkey" PRIMARY KEY ("submissionId","revision")
);

-- CreateTable
CREATE TABLE "AssessmentDeliveryOperation" (
    "submissionId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "requestSha" TEXT NOT NULL,
    "response" JSONB NOT NULL,

    CONSTRAINT "AssessmentDeliveryOperation_pkey" PRIMARY KEY ("submissionId","operationId")
);

-- CreateTable
CREATE TABLE "AssessmentDeliveryReceipt" (
    "submissionId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "operationId" TEXT,
    "requestSha" TEXT,
    "answerRevision" INTEGER NOT NULL,
    "writerGeneration" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "finalizedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AssessmentDeliveryReceipt_pkey" PRIMARY KEY ("submissionId")
);

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentDeliveryPublication_instituteId_quizId_revision_key" ON "AssessmentDeliveryPublication"("instituteId", "quizId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentDeliveryPublication_instituteId_quizId_id_key" ON "AssessmentDeliveryPublication"("instituteId", "quizId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentDeliveryCurrentPublication_instituteId_quizId_rev_key" ON "AssessmentDeliveryCurrentPublication"("instituteId", "quizId", "revision");

-- CreateIndex
CREATE INDEX "AssessmentDeliveryAttempt_deadline_idx" ON "AssessmentDeliveryAttempt"("deadline");

-- CreateIndex
CREATE INDEX "AssessmentDeliveryAttempt_publicationId_idx" ON "AssessmentDeliveryAttempt"("publicationId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentDeliveryAttempt_quizId_submissionId_key" ON "AssessmentDeliveryAttempt"("quizId", "submissionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentDeliveryReceipt_id_key" ON "AssessmentDeliveryReceipt"("id");

-- CreateIndex
CREATE UNIQUE INDEX "OnlineQuiz_instituteId_id_key" ON "OnlineQuiz"("instituteId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "QuizSubmission_quizId_id_key" ON "QuizSubmission"("quizId", "id");

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryPublication" ADD CONSTRAINT "AssessmentDeliveryPublication_instituteId_quizId_fkey" FOREIGN KEY ("instituteId", "quizId") REFERENCES "OnlineQuiz"("instituteId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryCurrentPublication" ADD CONSTRAINT "AssessmentDeliveryCurrentPublication_instituteId_quizId_re_fkey" FOREIGN KEY ("instituteId", "quizId", "revision") REFERENCES "AssessmentDeliveryPublication"("instituteId", "quizId", "revision") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryAttempt" ADD CONSTRAINT "AssessmentDeliveryAttempt_quizId_submissionId_fkey" FOREIGN KEY ("quizId", "submissionId") REFERENCES "QuizSubmission"("quizId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryAttempt" ADD CONSTRAINT "AssessmentDeliveryAttempt_instituteId_quizId_publicationId_fkey" FOREIGN KEY ("instituteId", "quizId", "publicationId") REFERENCES "AssessmentDeliveryPublication"("instituteId", "quizId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryAttempt" ADD CONSTRAINT "AssessmentDeliveryAttempt_submissionId_answerRevision_fkey" FOREIGN KEY ("submissionId", "answerRevision") REFERENCES "AssessmentDeliveryAnswerRevision"("submissionId", "revision") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryAnswerRevision" ADD CONSTRAINT "AssessmentDeliveryAnswerRevision_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "AssessmentDeliveryAttempt"("submissionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryOperation" ADD CONSTRAINT "AssessmentDeliveryOperation_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "AssessmentDeliveryAttempt"("submissionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryReceipt" ADD CONSTRAINT "AssessmentDeliveryReceipt_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "AssessmentDeliveryAttempt"("submissionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssessmentDeliveryReceipt" ADD CONSTRAINT "AssessmentDeliveryReceipt_submissionId_answerRevision_fkey" FOREIGN KEY ("submissionId", "answerRevision") REFERENCES "AssessmentDeliveryAnswerRevision"("submissionId", "revision") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Pin and event invariants for the reviewed migration. Legacy rows require no backfill.
ALTER TABLE "AssessmentDeliveryPublication" ADD CONSTRAINT "AssessmentDeliveryPublication_sealed"
  CHECK ("revision" > 0 AND "sourceDraftVersion" > 0 AND "manifestSha" ~ '^[a-f0-9]{64}$');
ALTER TABLE "AssessmentDeliveryAttempt" ADD CONSTRAINT "AssessmentDeliveryAttempt_valid_state"
  CHECK ("answerRevision" >= 0 AND "writerGeneration" > 0 AND isfinite("deadline")
    AND "manifestSha" ~ '^[a-f0-9]{64}$' AND "writerKeySha" ~ '^[a-f0-9]{64}$');
ALTER TABLE "AssessmentDeliveryAnswerRevision" ADD CONSTRAINT "AssessmentDeliveryAnswerRevision_valid_snapshot"
  CHECK ("revision" >= 0 AND jsonb_typeof("answers") = 'object' AND isfinite("acceptedAt"));
ALTER TABLE "AssessmentDeliveryReceipt" ADD CONSTRAINT "AssessmentDeliveryReceipt_valid_outcome"
  CHECK ("answerRevision" >= 0 AND "writerGeneration" > 0 AND isfinite("finalizedAt") AND (
    ("outcome" = 'MANUAL' AND "operationId" IS NOT NULL AND "requestSha" IS NOT NULL AND "requestSha" ~ '^[a-f0-9]{64}$')
    OR ("outcome" = 'DEADLINE' AND "operationId" IS NULL AND "requestSha" IS NULL)
  ));

CREATE FUNCTION "rejectAssessmentDeliveryUpdate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Assessment delivery history is append-only' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "AssessmentDeliveryPublication_append_only" BEFORE UPDATE ON "AssessmentDeliveryPublication"
FOR EACH ROW EXECUTE FUNCTION "rejectAssessmentDeliveryUpdate"();
CREATE TRIGGER "AssessmentDeliveryAnswerRevision_append_only" BEFORE UPDATE ON "AssessmentDeliveryAnswerRevision"
FOR EACH ROW EXECUTE FUNCTION "rejectAssessmentDeliveryUpdate"();
CREATE TRIGGER "AssessmentDeliveryOperation_append_only" BEFORE UPDATE ON "AssessmentDeliveryOperation"
FOR EACH ROW EXECUTE FUNCTION "rejectAssessmentDeliveryUpdate"();
CREATE TRIGGER "AssessmentDeliveryReceipt_append_only" BEFORE UPDATE ON "AssessmentDeliveryReceipt"
FOR EACH ROW EXECUTE FUNCTION "rejectAssessmentDeliveryUpdate"();

CREATE FUNCTION "keepAssessmentDeliveryAttemptPins"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."submissionId", NEW."publicationId", NEW."instituteId", NEW."quizId", NEW."formId", NEW."manifestSha", NEW."deadline")
       IS DISTINCT FROM ROW(OLD."submissionId", OLD."publicationId", OLD."instituteId", OLD."quizId", OLD."formId", OLD."manifestSha", OLD."deadline") THEN
    RAISE EXCEPTION 'Assessment delivery pins cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "AssessmentDeliveryAttempt_fixed_pins" BEFORE UPDATE ON "AssessmentDeliveryAttempt"
FOR EACH ROW EXECUTE FUNCTION "keepAssessmentDeliveryAttemptPins"();

-- The retention role must be created and granted separately by the approved database owner.
-- The application login must be a non-owner without membership in that role.
-- The check uses the login identity so changing the current role on a pooled connection cannot authorize deletion.
CREATE FUNCTION "authorizeAssessmentDeliveryRetention"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE retention_role oid := to_regrole('mathlogs_assessment_retention');
BEGIN
  IF retention_role IS NOT NULL AND pg_has_role(session_user, retention_role, 'MEMBER') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Assessment delivery history requires authorized retention' USING ERRCODE = '42501';
END;
$$;
CREATE TRIGGER "AssessmentDeliveryAnswerRevision_retention" BEFORE DELETE ON "AssessmentDeliveryAnswerRevision"
FOR EACH ROW EXECUTE FUNCTION "authorizeAssessmentDeliveryRetention"();
CREATE TRIGGER "AssessmentDeliveryReceipt_retention" BEFORE DELETE ON "AssessmentDeliveryReceipt"
FOR EACH ROW EXECUTE FUNCTION "authorizeAssessmentDeliveryRetention"();
CREATE TRIGGER "AssessmentDeliveryOperation_retention" BEFORE DELETE ON "AssessmentDeliveryOperation"
FOR EACH ROW EXECUTE FUNCTION "authorizeAssessmentDeliveryRetention"();

COMMIT;
