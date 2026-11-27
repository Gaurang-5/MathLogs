import { issueLearnerSession } from '../src/services/learnerSessionService';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { jsonSha, manifestDigest, sealedManifest, type PublishedManifest } from '../src/services/assessmentDeliveryContract';
import { openAssessmentDeliveryFixture } from './fixtures/assessmentDeliveryFixture';

import { fixtureReads, formFor, loadSealedReader } from './fixtures/sealedAssessmentPins';

test('composed sealed reader protects recovery and selected-form visuals on private Express HTTP', {
    skip: process.env.ASSESSMENT_DELIVERY_SEALED_HTTP !== '1', timeout: 30_000,
}, async () => {
    assert.equal(process.env.ASSESSMENT_DELIVERY_ENABLED, 'true');
    assert.equal(process.env.ASSESSMENT_DELIVERY_ADMISSION_ENABLED, 'true');
    assert.equal(process.env.DOTENV_CONFIG_PATH, '/dev/null');
    assert.equal(process.env.REDIS_URL, 'redis://127.0.0.1:1');
    const signingKey = process.env.JWT_SECRET;
    assert(signingKey && signingKey.startsWith('fixture-only-assessment-http-'));
    const createSealedPublicationPins = await loadSealedReader();
    const { db, url } = await openAssessmentDeliveryFixture();
    let server: Server | undefined;
    let appDb: PrismaClient | undefined;
    try {
        assert.equal(process.env.DATABASE_URL, url.href);
        const key = `sealed-http-${randomUUID()}`;
        const instituteId = `${key}-institute`, quizId = `${key}-quiz`, learnerId = `${key}-learner`;
        const batchId = `${key}-batch`, publicationId = `${key}-publication`;
        const identity = { instituteId, quizId, publicationVersion: 1, sourceDraftVersion: 1 };
        const forms = ['form-a', 'form-b'].map(id => formFor(id, instituteId));
        const closesAt = new Date(Date.now() + 120_000);
        const publication: PublishedManifest = { version: 1, ...identity, title: 'Synthetic sealed assessment',
            pointScale: 1000, totalMarkUnits: 1250, forms: forms.map(item => item.form), schedule: {
                durationMinutes: 10, opensAt: null, closesAt: closesAt.toISOString(),
            } };
        const manifestSha = manifestDigest(publication);
        const reads = fixtureReads({ ...identity, manifestDigest: manifestSha }, publicationId, forms);
        const pins = createSealedPublicationPins({ enabled: true, store: reads.store, sealedManifest, jsonSha });
        await db.$transaction(async tx => {
            await tx.institute.create({ data: { id: instituteId, name: 'Synthetic institute' } });
            await tx.batch.create({ data: { id: batchId, instituteId, name: 'Synthetic batch' } });
            await tx.student.create({ data: { id: learnerId, instituteId, batchId, name: 'Synthetic learner',
                parentName: 'Synthetic guardian', parentWhatsapp: '0000000000', status: 'ACTIVE' } });
            await tx.enrollment.create({ data: { id: `${key}-enrollment`, instituteId, studentId: learnerId, batchId,
                startedAt: new Date(Date.now() - 60_000) } });
            await tx.onlineQuiz.create({ data: { id: quizId, instituteId, batchId, title: 'Mutable legacy title', totalMarks: 1.25,
                isPublic: false, isFinalized: true, timeLimitMins: 1, availableFrom: new Date(Date.now() + 180_000) } });
            await tx.assessmentDeliveryPublication.create({ data: { id: publicationId, quizId, instituteId, revision: 1,
                sourceDraftVersion: 1, publishedAt: new Date(), manifest: publication, manifestSha } });
            await tx.assessmentDeliveryCurrentPublication.create({ data: { quizId, instituteId, revision: 1 } });
        });

        const { createApp } = await import('../src/index');
        ({ prisma: appDb } = await import('../src/prisma'));
        const app = createApp({ assessmentDeliveryPins: pins });
        app.set('trust proxy', false);
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        assert(address && typeof address === 'object' && address.address === '127.0.0.1');
        const base = `http://127.0.0.1:${address.port}/api/student-portal/quizzes/${quizId}/attempts`;
        const bearer = await issueLearnerSession(db, learnerId, instituteId);
        const headers = { Authorization: `Bearer ${bearer}` };
        const request = (path: string, body?: object) => fetch(`${base}${path}`, {
            headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(6_000),
        });
        const writerKey = randomUUID();
        const preview = await request('/current');
        assert.equal(preview.status, 200);
        assert.equal((await preview.json()).quiz.availableUntil, closesAt.toISOString());
        const start = await request('/start', { writerKey });
        assert.equal(start.status, 200);
        const started = await start.json();
        assert.equal(started.submission.deadlineAt, closesAt.toISOString());
        const attemptId = String(started.submission.id);
        const state = await db.assessmentDeliveryAttempt.findUniqueOrThrow({ where: { submissionId: attemptId } });
        const selected = forms.find(item => item.form.id === state.formId)!;
        const other = forms.find(item => item.form.id !== state.formId)!;
        const questionId = selected.form.questions[0].id;
        const answer = await request(`/${attemptId}/operations`, { kind: 'answers', operationId: randomUUID(),
            writerKey, generation: 1, revision: 0, answers: { [questionId]: 'option-b' } });
        assert.equal(answer.status, 200);

        const newer = { ...publication, publicationVersion: 2, schedule: { durationMinutes: 2, opensAt: null,
            closesAt: new Date(Date.now() + 240_000).toISOString() } };
        await db.$transaction(async tx => {
            await tx.assessmentDeliveryPublication.create({ data: { id: `${publicationId}-new`, quizId, instituteId,
                revision: 2, sourceDraftVersion: 1, publishedAt: new Date(), manifest: newer, manifestSha: manifestDigest(newer) } });
            await tx.assessmentDeliveryCurrentPublication.update({ where: { quizId }, data: { revision: 2 } });
        });
        const recoverPath = `/${attemptId}/recover`;
        const visualPath = `/${attemptId}/questions/${questionId}/visuals`;
        const recovered = await request(recoverPath);
        assert.equal(recovered.status, 200);
        const opened = await recovered.json();
        assert.equal(opened.submission.id, attemptId);
        assert.equal(opened.submission.deadlineAt, closesAt.toISOString());
        assert.equal(opened.submission.answerRevision, 1);
        assert.deepEqual(opened.submission.autoSavedAnswers, { [questionId]: 'option-b' });
        assert.deepEqual(opened.quiz.questions.map((q: { id: string }) => q.id), [questionId]);
        assert.deepEqual(opened.quiz.questions[0].optionIds, ['option-b', 'option-a']);
        assert.equal('grading' in opened.quiz.questions[0], false);
        assert.equal(reads.calls.blobs, 0);

        const selectedVisual = await request(`${visualPath}/${selected.asset.id}`);
        assert.equal(selectedVisual.status, 200);
        assert.match(selectedVisual.headers.get('content-type') ?? '', /^image\/svg\+xml/);
        assert.deepEqual(Buffer.from(await selectedVisual.arrayBuffer()), selected.asset.data);
        assert.equal(reads.calls.blobs, 1);
        const unselectedVisual = await request(`/${attemptId}/questions/${other.form.questions[0].id}/visuals/${other.asset.id}`);
        assert.equal(unselectedVisual.status, 404);
        assert.deepEqual(await unselectedVisual.json(), { code: 'ATTEMPT_UNAVAILABLE' });
        assert.equal(reads.calls.blobs, 1);

        const expectPinError = async (path: string) => {
            const response = await request(path);
            assert.equal(response.status, 409);
            assert.deepEqual(await response.json(), { code: 'ATTEMPT_CONTENT_UNAVAILABLE' });
        };
        for (const fault of ['missing-question', 'corrupt-question', 'missing-visual-metadata', 'corrupt-visual-metadata'] as const) {
            reads.inject(fault);
            await expectPinError(recoverPath);
            assert.equal(reads.calls.blobs, 1);
        }
        for (const fault of ['missing-visual-bytes', 'corrupt-visual-bytes'] as const) {
            reads.inject(fault);
            assert.equal((await request(recoverPath)).status, 200);
            await expectPinError(`${visualPath}/${selected.asset.id}`);
        }
        assert.equal(reads.calls.blobs, 3);
        reads.inject('none');

        const receiptPath = `/${attemptId}/receipt`;
        assert.equal((await request(receiptPath)).status, 404);
        const submitted = await request(`/${attemptId}/operations`, { kind: 'submit', operationId: randomUUID(),
            writerKey, generation: 1, revision: 1 });
        assert.equal(submitted.status, 200);
        const receipt = await submitted.json();
        reads.inject('missing-question');
        await expectPinError(recoverPath);
        const beforeReceipt = { ...reads.calls };
        const acknowledged = await request(receiptPath);
        assert.equal(acknowledged.status, 200);
        assert.equal(acknowledged.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await acknowledged.json(), receipt);
        assert.deepEqual(reads.calls, beforeReceipt);
        delete app.locals.assessmentDeliveryPins;
        const withoutResolver = await request(receiptPath);
        assert.equal(withoutResolver.status, 200);
        assert.deepEqual(await withoutResolver.json(), receipt);
        assert.equal((await request(recoverPath)).status, 503);
        const freshTab = await request('/current');
        assert.equal(freshTab.status, 200);
        assert.deepEqual(await freshTab.json(), { deliveryVersion: 1, ...receipt });
        assert.deepEqual(reads.calls, beforeReceipt);
        app.locals.assessmentDeliveryPins = pins;
        const foreign = jwt.sign({ studentId: 'other-learner', instituteId, role: 'STUDENT',
            sessionPurpose: 'STUDENT_PORTAL' }, signingKey, { expiresIn: '5m' });
        assert.equal((await fetch(`${base}${receiptPath}`, { headers: { Authorization: `Bearer ${foreign}` } })).status, 401);
        assert.equal((await fetch(`${base}${receiptPath}`)).status, 401);

        const beforeRevocation = { ...reads.calls };
        await db.enrollment.update({ where: { id: `${key}-enrollment` }, data: { status: 'ENDED', endedAt: new Date() } });
        for (const path of [recoverPath, receiptPath, `${visualPath}/${selected.asset.id}`]) {
            const denied = await request(path);
            assert.equal(denied.status, 404);
            assert.deepEqual(await denied.json(), { code: 'ATTEMPT_UNAVAILABLE' });
        }
        assert.deepEqual(reads.calls, beforeRevocation);
        await db.enrollment.update({ where: { id: `${key}-enrollment` }, data: { status: 'ACTIVE', endedAt: null } });
        const logoutUrl = `http://127.0.0.1:${address.port}/api/student-portal/logout`;
        // Fail the actual UPDATE after the route's admission SELECT has succeeded.
        // Scope the fixture trigger so other concurrent session tests are unaffected.
        await db.$executeRaw`CREATE FUNCTION m2_fixture_revoke_failure() RETURNS trigger AS $$
            BEGIN
                IF OLD."studentId" LIKE 'sealed-http-%' AND NEW."revokedAt" IS NOT NULL THEN
                    RAISE EXCEPTION 'synthetic revocation persistence failure' USING ERRCODE = '40001';
                END IF;
                RETURN NEW;
            END;
        $$ LANGUAGE plpgsql`;
        try {
            await db.$executeRaw`CREATE TRIGGER m2_fixture_revoke_failure
                BEFORE UPDATE ON "StudentPortalSession" FOR EACH ROW
                EXECUTE FUNCTION m2_fixture_revoke_failure()`;
            const failedLogout = await fetch(logoutUrl, { method: 'POST', headers });
            assert.equal(failedLogout.status, 503);
            assert.deepEqual(await failedLogout.json(), { code: 'SESSION_UNAVAILABLE' });
            assert.equal(failedLogout.headers.get('cache-control'), 'no-store');
            // The failure was not revocation: the same bearer remains valid until retry.
            const stillAdmitted = await request(receiptPath);
            assert.equal(stillAdmitted.status, 200);
            assert.deepEqual(await stillAdmitted.json(), receipt);
        } finally {
            await db.$executeRaw`DROP TRIGGER IF EXISTS m2_fixture_revoke_failure ON "StudentPortalSession"`;
            await db.$executeRaw`DROP FUNCTION m2_fixture_revoke_failure()`;
        }
        const logout = await fetch(logoutUrl, {
            method: 'POST', headers,
        });
        assert.equal(logout.status, 204);
        assert.equal((await fetch(logoutUrl, { method: 'POST', headers })).status, 401);
        for (const path of ['/current', recoverPath, receiptPath, `${visualPath}/${selected.asset.id}`]) {
            assert.equal((await request(path)).status, 401);
        }
        assert.equal((await request(`/${attemptId}/operations`, { kind: 'deadline' })).status, 401);
        const portalBase = `http://127.0.0.1:${address.port}/api/student-portal`;
        for (const path of ['/dashboard', '/quizzes', '/intelligence/v1/search', `/quizzes/${quizId}/result`]) {
            assert.equal((await fetch(portalBase + path, { headers })).status, 401);
        }
        assert.deepEqual(reads.calls, beforeRevocation);
        assert.equal(await db.quizSubmission.count({ where: { quizId, studentId: learnerId } }), 1);
        assert.deepEqual(await db.assessmentDeliveryAnswerRevision.findMany({ where: { submissionId: attemptId }, select: { revision: true },
            orderBy: { revision: 'asc' } }), [{ revision: 0 }, { revision: 1 }]);
        assert.equal(await db.assessmentDeliveryReceipt.count({ where: { submissionId: attemptId } }), 1);
    } finally {
        try {
            if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
        } finally { await Promise.all([db.$disconnect(), appDb?.$disconnect()]); }
    }
});
