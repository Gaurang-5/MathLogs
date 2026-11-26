-- AlterTable
ALTER TABLE "LearningRevision" ADD COLUMN     "playlistLabel" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "LearningChannel" ADD COLUMN     "authority" TEXT NOT NULL DEFAULT 'PUBLIC_REGISTERED',
ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "disconnectedAt" TIMESTAMPTZ(3),
ADD COLUMN     "displayTitle" TEXT,
ADD COLUMN     "providerMode" TEXT,
ADD COLUMN     "snapshotExpiresAt" TIMESTAMPTZ(3),
ADD COLUMN     "state" TEXT NOT NULL DEFAULT 'LEGACY',
ADD COLUMN     "syncedAt" TIMESTAMPTZ(3),
ADD COLUMN     "uploadsId" TEXT;

-- AlterTable
ALTER TABLE "LearningPlaylist" ADD COLUMN     "displayTitle" TEXT,
ADD COLUMN     "expiresAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "LearningVideo" ADD COLUMN     "availabilityUntil" TIMESTAMPTZ(3),
ADD COLUMN     "description" TEXT,
ADD COLUMN     "durationSeconds" INTEGER,
ADD COLUMN     "embeddable" BOOLEAN,
ADD COLUMN     "madeForKids" BOOLEAN,
ADD COLUMN     "publicVideo" BOOLEAN;

-- CreateTable
CREATE TABLE "LearningVideoSyncJob" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'QUEUED',
    "checkpoint" JSONB NOT NULL DEFAULT '{}',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "units" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "activeChannel" TEXT,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LearningVideoSyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningVideoQuota" (
    "day" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LearningVideoQuota_pkey" PRIMARY KEY ("day","mode")
);

-- CreateIndex
CREATE UNIQUE INDEX "LearningVideoSyncJob_activeChannel_key" ON "LearningVideoSyncJob"("activeChannel");

-- CreateIndex
CREATE INDEX "LearningVideoSyncJob_state_nextAttemptAt_idx" ON "LearningVideoSyncJob"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "LearningVideoSyncJob_instituteId_channelId_createdAt_idx" ON "LearningVideoSyncJob"("instituteId", "channelId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LearningVideoSyncJob_instituteId_channelId_requestKey_key" ON "LearningVideoSyncJob"("instituteId", "channelId", "requestKey");

-- CreateIndex
CREATE INDEX "LearningVideo_instituteId_channelId_source_expiresAt_idx" ON "LearningVideo"("instituteId", "channelId", "source", "expiresAt");

-- AddForeignKey
ALTER TABLE "LearningVideoSyncJob" ADD CONSTRAINT "LearningVideoSyncJob_instituteId_channelId_fkey" FOREIGN KEY ("instituteId", "channelId") REFERENCES "LearningChannel"("instituteId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

