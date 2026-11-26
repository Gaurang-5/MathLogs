-- Run exclusively as fixture owner during bootstrap of a new disposable cluster.
CREATE ROLE mathlogs_m2_auth LOGIN NOINHERIT;
ALTER DATABASE mathlogs_m1 SET mathlogs.m2_auth_isolation_id = :'marker';
GRANT CONNECT ON DATABASE mathlogs_m1 TO mathlogs_m2_auth;
GRANT USAGE ON SCHEMA public TO mathlogs_m2_auth;
GRANT SELECT (id, username, password, "passwordVersion", role, "instituteId"),
      UPDATE (password, "passwordVersion") ON "Admin" TO mathlogs_m2_auth;
GRANT INSERT (id, username, password, "instituteId", role) ON "Admin" TO mathlogs_m2_auth;
GRANT SELECT (id, name, status, slug, email, "phoneNumber", "teacherName", plan, config,
    "planExpiryDate", "planStartDate", "trialEndsAt", "suspensionReason",
    "includedQuizCredits", "lifetimeQuizCredits", "includedQuizCreditsExpireAt", "quizCreditsRenewAt",
    "coachingFeeMode", "coachingFeeModeSelectedAt", "claimedPhone", "publicPhone", "whatsappPhone",
    "billingCycle", city, area, "subjectsOffered", "googleMapsUrl", "isPubliclyListed", tagline),
    INSERT (id, name, slug, email, "phoneNumber", "teacherName", plan, "updatedAt"),
    UPDATE ("coachingFeeMode", "coachingFeeModeSelectedAt", "updatedAt", "teacherName", name, config, city, area, "subjectsOffered", "googleMapsUrl", "isPubliclyListed", tagline) ON "Institute" TO mathlogs_m2_auth;
GRANT SELECT (id, "adminId", "expiresAt", "revokedAt", "lastSeenAt"),
      INSERT (id, "adminId", "expiresAt", "deviceLabel"),
      UPDATE ("lastSeenAt", "revokedAt") ON "AdminSession" TO mathlogs_m2_auth;
GRANT SELECT (id, token, "adminId", "sessionId", "expiresAt"),
      INSERT (id, token, "adminId", "sessionId", "expiresAt"),
      DELETE ON "RefreshToken" TO mathlogs_m2_auth;
GRANT SELECT (id, identifier, otp, "expiresAt", "createdAt", verified),
    INSERT (id, identifier, otp, "expiresAt", "createdAt", verified),
    UPDATE (otp, "expiresAt", "createdAt", verified), DELETE ON "OtpToken" TO mathlogs_m2_auth;
GRANT SELECT (id, token, "instituteId", "isUsed", "expiresAt", "enrollmentIntent"),
    INSERT (id, token, "instituteId", "expiresAt"),
    UPDATE ("isUsed") ON "InviteToken" TO mathlogs_m2_auth;
GRANT SELECT (id, "instituteId", status, name, "humanId", "parentWhatsapp") ON "Student" TO mathlogs_m2_auth;
GRANT SELECT (id, "instituteId", "studentId", "batchId", status, "startedAt", "endedAt") ON "Enrollment" TO mathlogs_m2_auth;
GRANT SELECT (id, "instituteId", "teacherId", name) ON "Batch" TO mathlogs_m2_auth;
GRANT SELECT (id, "instituteId", "teacherId") ON "Test" TO mathlogs_m2_auth;

GRANT SELECT (id, "adminId", "actionClass", "otpHash", attempts, "lockedAt", "expiresAt",
    "verifiedAt", "consumedAt", "createdAt"),
    INSERT (id, "adminId", "actionClass", "otpHash", "expiresAt"),
    UPDATE ("otpHash", attempts, "lockedAt", "verifiedAt", "consumedAt") ON "SuperAdminReauthChallenge" TO mathlogs_m2_auth;
GRANT INSERT (id, action, "entityType", "entityId", "actorAdminId", "correlationId", "instituteId", "supportSessionId") ON "SuperAdminAuditLog" TO mathlogs_m2_auth;

GRANT SELECT (id, "instituteId") ON "SupportTicket", "InternalCase" TO mathlogs_m2_auth;
GRANT SELECT (id, "adminId", "instituteId", "ticketId", "caseId", reason, "createdAt", "expiresAt", "endedAt", "endReason"),
    INSERT (id, "adminId", "instituteId", "ticketId", "caseId", reason, "expiresAt"),
    UPDATE ("endedAt", "endReason") ON "SuperAdminSupportSession" TO mathlogs_m2_auth;
