import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import { issueLearnerSession, learnerSessionClaims, lockLearnerSession, revokeLearnerSession } from '../src/services/learnerSessionService';
import { openAssessmentDeliveryFixture } from './fixtures/assessmentDeliveryFixture';

test('enabled sessions reject legacy, overlong, wrong-purpose and malformed claims', () => {
    process.env.LEARNER_SESSIONS_ENABLED = 'true';
    const key = process.env.JWT_SECRET!;
    const base = { studentId: 'student', instituteId: 'institute', role: 'STUDENT', sessionPurpose: 'STUDENT_PORTAL', sid: randomUUID() };
    const token = (claims: object, expiresIn: number = 3600) => `Bearer ${jwt.sign(claims, key, { expiresIn })}`;
    assert.equal(learnerSessionClaims(token(base)).sessionId, base.sid);
    for (const claims of [{ ...base, sid: undefined }, { ...base, sid: 'bad' }, { ...base, role: 'TEACHER' },
        { ...base, purpose: '' }, { ...base, tokenUse: 'access' }, { ...base, instituteId: '' }]) {
        assert.throws(() => learnerSessionClaims(token(claims)), /UNAUTHORIZED/);
    }
    assert.throws(() => learnerSessionClaims(token(base, 3601)), /UNAUTHORIZED/);
    assert.throws(() => learnerSessionClaims(token(base, -1)), /UNAUTHORIZED/);
});

test('durable sessions fence revocation, expiry and tenant mismatch with real row locks', {
    skip: process.env.ASSESSMENT_DELIVERY_TEST_DISPOSABLE !== '1', timeout: 20_000,
}, async () => {
    const { db } = await openAssessmentDeliveryFixture();
    const id = `session-${randomUUID()}`;
    try {
        await db.institute.create({ data: { id, name: 'Synthetic session institute' } });
        await db.student.create({ data: { id, instituteId: id, name: 'Synthetic learner', parentName: 'Synthetic guardian', parentWhatsapp: '0000000000', status: 'ACTIVE' } });
        const token = await issueLearnerSession(db, id, id);
        const actor = learnerSessionClaims(`Bearer ${token}`);
        const claims = jwt.decode(token) as jwt.JwtPayload;
        assert.equal(claims.exp! - claims.iat!, 3600);
        await db.$transaction(tx => lockLearnerSession(tx, actor));
        for (const wrong of [{ ...actor, learnerId: 'wrong' }, { ...actor, instituteId: 'wrong' }, { ...actor, sessionId: randomUUID() }]) {
            await assert.rejects(db.$transaction(tx => lockLearnerSession(tx, wrong)), /UNAUTHORIZED/);
        }
        let acquired!: () => void, release!: () => void;
        const held = new Promise<void>(resolve => { acquired = resolve; });
        const finish = new Promise<void>(resolve => { release = resolve; });
        const active = db.$transaction(async tx => {
            await lockLearnerSession(tx, actor);
            acquired();
            await finish;
        });
        await held;
        let revoked = false;
        const revocation = revokeLearnerSession(db, actor).then(() => { revoked = true; });
        try {
            // Observe a PostgreSQL lock wait instead of assuming a scheduler delay.
            const deadline = Date.now() + 3000;
            let waiting = false;
            while (Date.now() < deadline && !waiting) {
                const rows = await db.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (
                    SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                    AND wait_event_type='Lock' AND query LIKE 'UPDATE "StudentPortalSession"%'
                ) AS waiting`;
                waiting = rows[0].waiting;
                if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert(waiting, 'revocation must wait for the active operation transaction');
            assert.equal(revoked, false);
        } finally { release(); await active; await revocation; }
        await assert.rejects(db.$transaction(tx => lockLearnerSession(tx, actor)), /UNAUTHORIZED/);
        await revokeLearnerSession(db, actor); // Idempotent.
        const next = learnerSessionClaims(`Bearer ${await issueLearnerSession(db, id, id)}`);
        assert.notEqual(next.sessionId, actor.sessionId);
        await db.$transaction(tx => lockLearnerSession(tx, next));
        await db.$executeRaw`UPDATE "StudentPortalSession" SET "createdAt"=clock_timestamp()-interval '2 hours',
            "expiresAt"=clock_timestamp()-interval '1 hour' WHERE id=${next.sessionId}`;
        await assert.rejects(db.$transaction(tx => lockLearnerSession(tx, next)), /UNAUTHORIZED/);
    } finally { await db.$disconnect(); }
});
