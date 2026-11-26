-- CreateEnum
CREATE TYPE "LearningResourceKind" AS ENUM ('PDF', 'IMAGE', 'TEXT', 'NOTE', 'QUIZ_QUESTION', 'VIDEO', 'TRANSCRIPT', 'ANNOTATION');

-- CreateEnum
CREATE TYPE "LearningAudience" AS ENUM ('STAFF', 'BATCH', 'INSTITUTE');

-- CreateEnum
CREATE TYPE "LearningProcessingState" AS ENUM ('PENDING', 'READY', 'REVIEW', 'FAILED');

-- CreateEnum
CREATE TYPE "LearningAssetState" AS ENUM ('RESERVED', 'STORED', 'DELETING');

-- CreateTable
CREATE TABLE "SyllabusContext" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    "board" TEXT NOT NULL,
    "grade" TEXT NOT NULL,
    "academicYear" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "textbook" TEXT NOT NULL,
    "edition" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyllabusContext_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningResource" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "uploaderId" TEXT NOT NULL,
    "kind" "LearningResourceKind" NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "currentRevision" INTEGER NOT NULL DEFAULT 1,
    "publishedRevision" INTEGER,
    "audience" "LearningAudience" NOT NULL DEFAULT 'STAFF',
    "quizId" TEXT,
    "quizQuestionId" TEXT,
    "retentionUntil" TIMESTAMPTZ(3) NOT NULL,
    "withdrawnAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LearningResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningRevision" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "authorId" TEXT NOT NULL,
    "contextId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "inlineText" TEXT,
    "language" TEXT NOT NULL,
    "chapter" TEXT NOT NULL,
    "exercise" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "concept" TEXT NOT NULL,
    "locationKey" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "permissionRef" TEXT NOT NULL,
    "searchable" BOOLEAN NOT NULL,
    "publishable" BOOLEAN NOT NULL,
    "processing" "LearningProcessingState" NOT NULL,
    "warning" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "videoId" TEXT,
    "startSeconds" INTEGER,
    "endSeconds" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LearningRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningSegment" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "page" INTEGER,
    "text" TEXT NOT NULL,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "LearningSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningResourceGrant" (
    "instituteId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,

    CONSTRAINT "LearningResourceGrant_pkey" PRIMARY KEY ("instituteId","resourceId","batchId")
);

-- CreateTable
CREATE TABLE "LearningAsset" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "mime" TEXT NOT NULL,
    "state" "LearningAssetState" NOT NULL DEFAULT 'RESERVED',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LearningAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningChannel" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "platformId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "attestation" TEXT NOT NULL,
    "verifiedAt" TIMESTAMPTZ(3),

    CONSTRAINT "LearningChannel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningPlaylist" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "platformId" TEXT NOT NULL,

    CONSTRAINT "LearningPlaylist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningVideo" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "channelId" TEXT,
    "platformId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'TEACHER_REFERENCE',
    "refreshedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),
    "disabledAt" TIMESTAMPTZ(3),

    CONSTRAINT "LearningVideo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningPlaylistVideo" (
    "instituteId" TEXT NOT NULL,
    "playlistId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "position" INTEGER,

    CONSTRAINT "LearningPlaylistVideo_pkey" PRIMARY KEY ("instituteId","playlistId","videoId")
);

-- CreateIndex
CREATE UNIQUE INDEX "SyllabusContext_instituteId_identity_key" ON "SyllabusContext"("instituteId", "identity");

-- CreateIndex
CREATE UNIQUE INDEX "SyllabusContext_instituteId_id_key" ON "SyllabusContext"("instituteId", "id");

-- CreateIndex
CREATE INDEX "LearningResource_instituteId_uploaderId_updatedAt_idx" ON "LearningResource"("instituteId", "uploaderId", "updatedAt");

-- CreateIndex
CREATE INDEX "LearningResource_instituteId_audience_retentionUntil_idx" ON "LearningResource"("instituteId", "audience", "retentionUntil");

-- CreateIndex
CREATE INDEX "LearningResource_retentionUntil_withdrawnAt_idx" ON "LearningResource"("retentionUntil", "withdrawnAt");

-- CreateIndex
CREATE UNIQUE INDEX "LearningResource_instituteId_id_key" ON "LearningResource"("instituteId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LearningResource_instituteId_quizQuestionId_key" ON "LearningResource"("instituteId", "quizQuestionId");

-- CreateIndex
CREATE INDEX "LearningRevision_instituteId_contextId_locationKey_idx" ON "LearningRevision"("instituteId", "contextId", "locationKey");

-- CreateIndex
CREATE INDEX "LearningRevision_instituteId_language_idx" ON "LearningRevision"("instituteId", "language");

-- CreateIndex
CREATE UNIQUE INDEX "LearningRevision_instituteId_id_key" ON "LearningRevision"("instituteId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LearningRevision_instituteId_resourceId_number_key" ON "LearningRevision"("instituteId", "resourceId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "LearningSegment_instituteId_revisionId_ordinal_key" ON "LearningSegment"("instituteId", "revisionId", "ordinal");

-- CreateIndex
CREATE INDEX "LearningResourceGrant_instituteId_batchId_idx" ON "LearningResourceGrant"("instituteId", "batchId");

-- CreateIndex
CREATE UNIQUE INDEX "LearningAsset_objectKey_key" ON "LearningAsset"("objectKey");

-- CreateIndex
CREATE INDEX "LearningAsset_instituteId_state_idx" ON "LearningAsset"("instituteId", "state");

-- CreateIndex
CREATE INDEX "LearningAsset_state_updatedAt_idx" ON "LearningAsset"("state", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LearningAsset_instituteId_resourceId_key" ON "LearningAsset"("instituteId", "resourceId");

-- CreateIndex
CREATE UNIQUE INDEX "LearningAsset_instituteId_sha256_key" ON "LearningAsset"("instituteId", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "LearningChannel_instituteId_id_key" ON "LearningChannel"("instituteId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LearningChannel_instituteId_platformId_key" ON "LearningChannel"("instituteId", "platformId");

-- CreateIndex
CREATE UNIQUE INDEX "LearningPlaylist_instituteId_id_key" ON "LearningPlaylist"("instituteId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LearningPlaylist_instituteId_channelId_platformId_key" ON "LearningPlaylist"("instituteId", "channelId", "platformId");

-- CreateIndex
CREATE UNIQUE INDEX "LearningVideo_instituteId_id_key" ON "LearningVideo"("instituteId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LearningVideo_instituteId_platformId_source_key" ON "LearningVideo"("instituteId", "platformId", "source");

-- CreateIndex
CREATE UNIQUE INDEX "Batch_instituteId_id_key" ON "Batch"("instituteId", "id");

-- AddForeignKey
ALTER TABLE "SyllabusContext" ADD CONSTRAINT "SyllabusContext_instituteId_fkey" FOREIGN KEY ("instituteId") REFERENCES "Institute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningResource" ADD CONSTRAINT "LearningResource_instituteId_fkey" FOREIGN KEY ("instituteId") REFERENCES "Institute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningRevision" ADD CONSTRAINT "LearningRevision_instituteId_resourceId_fkey" FOREIGN KEY ("instituteId", "resourceId") REFERENCES "LearningResource"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningRevision" ADD CONSTRAINT "LearningRevision_instituteId_contextId_fkey" FOREIGN KEY ("instituteId", "contextId") REFERENCES "SyllabusContext"("instituteId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "LearningRevision" ADD CONSTRAINT "LearningRevision_instituteId_videoId_fkey" FOREIGN KEY ("instituteId", "videoId") REFERENCES "LearningVideo"("instituteId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "LearningSegment" ADD CONSTRAINT "LearningSegment_instituteId_revisionId_fkey" FOREIGN KEY ("instituteId", "revisionId") REFERENCES "LearningRevision"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningResourceGrant" ADD CONSTRAINT "LearningResourceGrant_instituteId_resourceId_fkey" FOREIGN KEY ("instituteId", "resourceId") REFERENCES "LearningResource"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningResourceGrant" ADD CONSTRAINT "LearningResourceGrant_instituteId_batchId_fkey" FOREIGN KEY ("instituteId", "batchId") REFERENCES "Batch"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningAsset" ADD CONSTRAINT "LearningAsset_instituteId_fkey" FOREIGN KEY ("instituteId") REFERENCES "Institute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningAsset" ADD CONSTRAINT "LearningAsset_instituteId_resourceId_fkey" FOREIGN KEY ("instituteId", "resourceId") REFERENCES "LearningResource"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningChannel" ADD CONSTRAINT "LearningChannel_instituteId_fkey" FOREIGN KEY ("instituteId") REFERENCES "Institute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningPlaylist" ADD CONSTRAINT "LearningPlaylist_instituteId_channelId_fkey" FOREIGN KEY ("instituteId", "channelId") REFERENCES "LearningChannel"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningVideo" ADD CONSTRAINT "LearningVideo_instituteId_fkey" FOREIGN KEY ("instituteId") REFERENCES "Institute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningVideo" ADD CONSTRAINT "LearningVideo_instituteId_channelId_fkey" FOREIGN KEY ("instituteId", "channelId") REFERENCES "LearningChannel"("instituteId", "id") ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "LearningPlaylistVideo" ADD CONSTRAINT "LearningPlaylistVideo_instituteId_playlistId_fkey" FOREIGN KEY ("instituteId", "playlistId") REFERENCES "LearningPlaylist"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningPlaylistVideo" ADD CONSTRAINT "LearningPlaylistVideo_instituteId_videoId_fkey" FOREIGN KEY ("instituteId", "videoId") REFERENCES "LearningVideo"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Lexical retrieval is available on standard PostgreSQL. Derived vectors contain only searchable data.
ALTER TABLE "LearningRevision" ADD COLUMN "searchVector" tsvector GENERATED ALWAYS AS (
  CASE WHEN "searchable" THEN
    setweight(to_tsvector('simple'::regconfig, "title"), 'A') ||
    setweight(to_tsvector('simple'::regconfig, "description" || ' ' || "chapter" || ' ' || "exercise" || ' ' || "question" || ' ' || "concept"), 'B')
  ELSE ''::tsvector END
) STORED;
ALTER TABLE "LearningSegment" ADD COLUMN "searchVector" tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, "text")) STORED;
CREATE INDEX "LearningRevision_searchVector_gin" ON "LearningRevision" USING GIN ("searchVector");
CREATE INDEX "LearningSegment_searchVector_gin" ON "LearningSegment" USING GIN ("searchVector");

ALTER TABLE "LearningRevision" ADD CONSTRAINT "LearningRevision_time_bounds"
  CHECK (("startSeconds" IS NULL AND "endSeconds" IS NULL) OR
         ("videoId" IS NOT NULL AND "startSeconds" IS NOT NULL AND "endSeconds" IS NOT NULL AND
          "startSeconds" >= 0 AND "endSeconds" > "startSeconds"));
ALTER TABLE "LearningAsset" ADD CONSTRAINT "LearningAsset_bytes_check" CHECK ("bytes" > 0);
ALTER TABLE "LearningVideo" ADD CONSTRAINT "LearningVideo_source_refresh_policy"
  CHECK (("source" = 'TEACHER_REFERENCE') OR
        ("source" = 'YOUTUBE_API_DISPLAY_ONLY' AND "refreshedAt" IS NOT NULL AND "expiresAt" IS NOT NULL));

-- Preserve a private deletion obligation if a pre-existing institute deletion cascades.
CREATE TABLE "LearningStorageDeletion" (
  "objectKey" TEXT PRIMARY KEY,
  "queuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "LearningStorageDeletion_queuedAt_idx" ON "LearningStorageDeletion" ("queuedAt");
CREATE FUNCTION learning_queue_storage_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "LearningStorageDeletion" ("objectKey") VALUES (OLD."objectKey") ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;
CREATE TRIGGER learning_asset_delete AFTER DELETE ON "LearningAsset"
  FOR EACH ROW EXECUTE FUNCTION learning_queue_storage_deletion();
