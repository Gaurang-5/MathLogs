import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { jsonSha, manifestDigest, sealedManifest, type DeliveredForm, type PublishedManifest, type VisualPin } from '../src/services/assessmentDeliveryContract';
import type { AssessmentDeliveryPins } from '../src/services/assessmentDeliveryService';
import { openAssessmentDeliveryFixture } from './fixtures/assessmentDeliveryFixture';

const READER_SHA = 'fef2a9897e243d8aebd334fa5fac84c7d319acc5ea72bcf24c5875bdd50884bf';
const hashBytes = (data: Buffer) => createHash('sha256').update(data).digest('hex');
type Binding = Parameters<AssessmentDeliveryPins['verify']>[1];
type Fault = 'none' | 'missing-question' | 'corrupt-question' | 'missing-visual-metadata' | 'corrupt-visual-metadata' |
    'missing-visual-bytes' | 'corrupt-visual-bytes';

function formFor(id: string, instituteId: string) {
    const data = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Fixture ${id}</title></svg>`);
    const metadata = { mime: 'image/svg+xml' as const, byteLength: data.length, alt: `Synthetic diagram ${id}` };
    const visual = { id: `${id}-visual`, revision: 'visual-r1', sha256: hashBytes(data), metadataSha256: jsonSha(metadata), alt: metadata.alt };
    const privateRule = { responseSchema: { kind: 'single' }, correctOptionId: 'option-b' };
    const grading = { revision: 'grading-r1', sha256: jsonSha(privateRule), responseSchemaSha256: jsonSha(privateRule.responseSchema) };
    const content = { prompt: `Synthetic question ${id}`, markUnits: 1250, response: 'single' as const,
        options: [{ id: 'option-a', label: 'A' }, { id: 'option-b', label: 'B' }], visuals: [visual], grading };
    const base = id === 'form-a' ? content : { ...content, prompt: 'Synthetic base variant' };
    const revision = 'q-r1';
    const variant = id === 'form-a' ? revision : 'variant-r1';
    const questionId = `${id}-question`;
    const question = { ...content, id: questionId, revision, revisionSha256: jsonSha(base), variant,
        variantSha256: jsonSha(content), options: [...content.options].reverse() };
    const asset = { ...visual, instituteId, metadata, data };
    return { form: { id, questions: [question] }, asset, revisions: {
        question: { instituteId, questionId, revision, content: base },
        variant: variant === revision ? undefined : { instituteId, questionId, revision: variant, sourceQuestionRevision: revision, content },
        grading: { instituteId, questionId, revision: grading.revision, content: privateRule },
        visuals: [asset],
    } };
}

function fixtureReads(binding: Binding, publicationId: string, forms: ReturnType<typeof formFor>[]) {
    const exact = new WeakSet<Prisma.TransactionClient>();
    const calls = { publications: 0, revisions: 0, blobs: 0 };
    let fault: Fault = 'none';
    return { calls, inject: (next: Fault) => { fault = next; }, store: {
        async readPublication(tx: Prisma.TransactionClient, context: Binding) {
            calls.publications++;
            assert.deepEqual(context, binding);
            const row = await tx.assessmentDeliveryPublication.findUnique({ where: {
                instituteId_quizId_revision: { instituteId: context.instituteId, quizId: context.quizId, revision: context.publicationVersion },
            } });
            if (!row || row.id !== publicationId || row.sourceDraftVersion !== context.sourceDraftVersion ||
                row.manifestSha !== context.manifestDigest) return null;
            exact.add(tx);
            return { ...context, manifest: row.manifest };
        },
        async readFormRevisions(tx: Prisma.TransactionClient, context: Binding, selected: DeliveredForm) {
            calls.revisions++;
            assert(exact.has(tx));
            assert.deepEqual(context, binding);
            const record = forms.find(item => item.form.id === selected.id);
            if (!record) return null;
            assert.deepEqual(selected, record.form);
            if (fault === 'missing-question') return [null];
            const { question, variant, grading, visuals } = record.revisions;
            return [{
                question: fault === 'corrupt-question' ? { ...question, content: { ...question.content, prompt: 'changed' } } : question,
                variant, grading,
                // Recovery has access to metadata only. Bytes stay behind readVisualRevision.
                visuals: fault === 'missing-visual-metadata' ? [null] : visuals.map(({ data: _data, ...visual }) =>
                    fault === 'corrupt-visual-metadata' ? { ...visual, metadata: { ...visual.metadata, alt: 'changed' } } : visual),
            }];
        },
        async readVisualRevision(tx: Prisma.TransactionClient, context: Binding, pin: VisualPin) {
            calls.blobs++;
            assert(exact.has(tx));
            assert.deepEqual(context, binding);
            if (fault === 'missing-visual-bytes') return null;
            const asset = forms.find(item => item.asset.id === pin.id && item.asset.revision === pin.revision)?.asset;
            if (!asset) return null;
            if (fault !== 'corrupt-visual-bytes') return asset;
            const data = Buffer.from(asset.data);
            data[data.length - 1] ^= 1;
            return { ...asset, data };
        },
    } };
}

type ReaderModule = {
    createSealedPublicationPins(input: { enabled: boolean; store: ReturnType<typeof fixtureReads>['store'];
        sealedManifest: typeof sealedManifest; jsonSha: typeof jsonSha }): AssessmentDeliveryPins;
};

test('composed sealed reader protects recovery and selected-form visuals on private Express HTTP', {
    skip: process.env.ASSESSMENT_DELIVERY_SEALED_HTTP !== '1', timeout: 30_000,
}, async () => {
    assert.equal(process.env.ASSESSMENT_DELIVERY_ENABLED, 'true');
    assert.equal(process.env.ASSESSMENT_DELIVERY_ADMISSION_ENABLED, 'true');
    assert.equal(process.env.DOTENV_CONFIG_PATH, '/dev/null');
    assert.equal(process.env.REDIS_URL, 'redis://127.0.0.1:1');
    const signingKey = process.env.JWT_SECRET;
    assert(signingKey && signingKey.startsWith('fixture-only-assessment-http-'));
    const source = process.env.ASSESSMENT_SEALED_READER_SOURCE ?? '';
    assert(isAbsolute(source) && realpathSync(source) === source);
    assert.equal(hashBytes(readFileSync(source)), READER_SHA);
    const { createSealedPublicationPins } = await import(pathToFileURL(source).href) as ReaderModule;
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
        const bearer = jwt.sign({ studentId: learnerId, instituteId, role: 'STUDENT', sessionPurpose: 'STUDENT_PORTAL' }, signingKey, { expiresIn: '5m' });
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

        const beforeRevocation = { ...reads.calls };
        await db.enrollment.update({ where: { id: `${key}-enrollment` }, data: { status: 'ENDED', endedAt: new Date() } });
        for (const path of [recoverPath, `${visualPath}/${selected.asset.id}`]) {
            const denied = await request(path);
            assert.equal(denied.status, 404);
            assert.deepEqual(await denied.json(), { code: 'ATTEMPT_UNAVAILABLE' });
        }
        assert.deepEqual(reads.calls, beforeRevocation);
        assert.equal(await db.quizSubmission.count({ where: { quizId, studentId: learnerId } }), 1);
        assert.deepEqual(await db.assessmentDeliveryAnswerRevision.findMany({ where: { submissionId: attemptId }, select: { revision: true },
            orderBy: { revision: 'asc' } }), [{ revision: 0 }, { revision: 1 }]);
        assert.equal(await db.assessmentDeliveryReceipt.count({ where: { submissionId: attemptId } }), 0);
    } finally {
        try {
            if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
        } finally { await Promise.all([db.$disconnect(), appDb?.$disconnect()]); }
    }
});
