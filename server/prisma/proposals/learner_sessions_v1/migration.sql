-- Review proposal only; Express is the sole issuer and revoker.
BEGIN;
CREATE UNIQUE INDEX "Student_instituteId_id_session_key" ON "Student"("instituteId",id);
CREATE TABLE "StudentPortalSession" (
    id TEXT PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    FOREIGN KEY ("instituteId","studentId") REFERENCES "Student"("instituteId",id) ON DELETE CASCADE,
    CHECK ("expiresAt">"createdAt")
);
CREATE INDEX "StudentPortalSession_student_idx" ON "StudentPortalSession"("instituteId","studentId");
CREATE INDEX "StudentPortalSession_expiry_idx" ON "StudentPortalSession"("expiresAt");
COMMIT;
