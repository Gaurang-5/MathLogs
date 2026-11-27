import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import type { RequestHandler } from 'express';
import { prisma } from '../prisma';
import { getJwtSecret } from '../utils/env';
import { DeliveryError } from './assessmentDeliveryContract';

export type LearnerSessionActor = { learnerId: string; instituteId: string; sessionId?: string };
export const learnerSessionsEnabled = () => process.env.LEARNER_SESSIONS_ENABLED === 'true';
const denied = () => new DeliveryError(401, 'UNAUTHORIZED');

export function learnerSessionClaims(authorization?: string): LearnerSessionActor {
    try {
        const raw = authorization?.match(/^Bearer (\S+)$/)?.[1];
        const c = jwt.verify(raw ?? '', getJwtSecret(), { algorithms: ['HS256'] });
        if (typeof c !== 'object' || c.role !== 'STUDENT' || c.sessionPurpose !== 'STUDENT_PORTAL'
            || typeof c.studentId !== 'string' || !c.studentId || typeof c.instituteId !== 'string' || !c.instituteId
            || !Number.isSafeInteger(c.exp) || 'purpose' in c || 'kind' in c
            || (c.tokenUse !== undefined && c.tokenUse !== 'student')) throw denied();
        if (learnerSessionsEnabled() && (typeof c.sid !== 'string'
            || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(c.sid)
            || !Number.isSafeInteger(c.iat) || c.iat! > Math.floor(Date.now() / 1000)
            || c.exp! <= c.iat! || c.exp! - c.iat! > 3600)) throw denied();
        return { learnerId: c.studentId, instituteId: c.instituteId,
            sessionId: typeof c.sid === 'string' ? c.sid : undefined };
    } catch { throw denied(); }
}

// Hold this lock through the protected transaction. A revocation cannot commit
// while an already admitted operation is still committing its changes.
export async function lockLearnerSession(tx: Prisma.TransactionClient, actor: LearnerSessionActor): Promise<void> {
    if (!learnerSessionsEnabled()) return;
    if (!actor.sessionId) throw denied();
    const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT x.id FROM "StudentPortalSession" x
        JOIN "Student" s ON s.id=x."studentId" AND s."instituteId"=x."instituteId"
        JOIN "Institute" i ON i.id=x."instituteId"
        WHERE x.id=${actor.sessionId} AND x."studentId"=${actor.learnerId}
          AND x."instituteId"=${actor.instituteId} AND x."revokedAt" IS NULL
          AND x."expiresAt">clock_timestamp() AND s.status='ACTIVE' AND i.status='ACTIVE'
        FOR SHARE OF x,s,i`;
    if (!rows.length) throw denied();
    // The first query can wait behind another writer. Check the wall clock
    // again after all row locks are held, rather than admitting an expired session.
    const live = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "StudentPortalSession" WHERE id=${actor.sessionId}
          AND "expiresAt">clock_timestamp() AND "revokedAt" IS NULL`;
    if (!live.length) throw denied();
}

export async function issueLearnerSession(db: PrismaClient, learnerId: string, instituteId: string): Promise<string> {
    const claims = { studentId: learnerId, instituteId, role: 'STUDENT', sessionPurpose: 'STUDENT_PORTAL' };
    if (!learnerSessionsEnabled()) return jwt.sign(claims, getJwtSecret(), { expiresIn: '30d' });
    return db.$transaction(async tx => {
        const sid = randomUUID();
        const rows = await tx.$queryRaw<{ createdAt: Date; expiresAt: Date }[]>`
            WITH clock AS (SELECT date_trunc('second',clock_timestamp()) AS now)
            INSERT INTO "StudentPortalSession" (id,"studentId","instituteId","createdAt","expiresAt")
            SELECT ${sid},s.id,i.id,clock.now,clock.now+interval '1 hour'
            FROM "Student" s JOIN "Institute" i ON i.id=s."instituteId" CROSS JOIN clock
            WHERE s.id=${learnerId} AND i.id=${instituteId} AND s.status='ACTIVE' AND i.status='ACTIVE'
            RETURNING "createdAt","expiresAt"`;
        if (!rows.length) throw denied();
        return jwt.sign({ ...claims, sid, iat: Math.floor(rows[0].createdAt.getTime() / 1000),
            exp: Math.floor(rows[0].expiresAt.getTime() / 1000) }, getJwtSecret());
    });
}

export async function revokeLearnerSession(db: PrismaClient, actor: LearnerSessionActor): Promise<void> {
    if (!learnerSessionsEnabled() || !actor.sessionId) throw denied();
    await db.$executeRaw`UPDATE "StudentPortalSession" SET "revokedAt"=COALESCE("revokedAt",clock_timestamp())
        WHERE id=${actor.sessionId} AND "studentId"=${actor.learnerId} AND "instituteId"=${actor.instituteId}`;
}

export const requireLearnerSession: RequestHandler = async (req, res, next) => {
    if (!learnerSessionsEnabled()) return next();
    res.set('Cache-Control', 'no-store');
    try {
        const actor = learnerSessionClaims(req.headers.authorization);
        await prisma.$transaction(tx => lockLearnerSession(tx, actor));
        next();
    } catch (error) {
        res.status(error instanceof DeliveryError ? error.status : 503).json({
            code: error instanceof DeliveryError ? error.code : 'SESSION_UNAVAILABLE',
        });
    }
};
