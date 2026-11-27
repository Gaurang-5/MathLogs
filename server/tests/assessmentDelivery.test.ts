import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { PrismaClient } from '@prisma/client';
import { admissionSchedule, manifestDigest, pinnedDeadline, sealedManifest, sha256, PINNED_DELIVERY_MARKER,
    type PublicationBinding } from '../src/services/assessmentDeliveryContract';
import { createAssessmentDelivery, type AssessmentDeliveryPins } from '../src/services/assessmentDeliveryService';
import { openAssessmentDeliveryFixture } from './fixtures/assessmentDeliveryFixture';

const actor = { learnerId: 'learner', instituteId: 'institute' };
const now = new Date('2026-11-27T00:00:00Z');
const cutoff = new Date(now.getTime() + 300_000);
const beforeCutoff = new Date(cutoff.getTime() - 1);
const writer = 'a4ff2854-5b6a-4fa8-8238-9eda02ec3792';
const nextWriter = '3a60bc12-6e77-443d-b1a0-107cb685c737';
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
const manifest = {
    version: 1, instituteId: actor.instituteId, quizId: 'quiz', publicationVersion: 1,
    sourceDraftVersion: 2, title: 'Synthetic assessment', pointScale: 1_000, totalMarkUnits: 1_250,
    forms: [{ id: 'form', questions: [{
        id: 'question', revision: 'q1', revisionSha256: 'a'.repeat(64), variant: 'v1', variantSha256: 'b'.repeat(64),
        prompt: 'Synthetic question', response: 'single', markUnits: 1_250,
        options: [{ id: 'b', label: 'Second label' }, { id: 'a', label: 'First label' }],
        visuals: [{ id: 'diagram', revision: 'r1', sha256: createHash('sha256').update(svg).digest('hex'),
            metadataSha256: 'c'.repeat(64), alt: 'Synthetic diagram' }],
        grading: { revision: 'g1', sha256: 'd'.repeat(64), responseSchemaSha256: 'e'.repeat(64) },
    }] }],
};

function harness() {
    const publication = { id: 'pub', quizId: 'quiz', instituteId: actor.instituteId, revision: 1,
        sourceDraftVersion: 2, manifest, manifestSha: manifestDigest(manifest), publishedAt: now };
    const submission = { id: 'attempt', quizId: 'quiz', startedAt: now, submittedAt: null as Date | null,
        shuffledQuestions: PINNED_DELIVERY_MARKER, autoSavedAnswers: {} };
    const state = { submissionId: 'attempt', instituteId: actor.instituteId, publication, submission,
        manifestSha: publication.manifestSha, formId: 'form', writerGeneration: 1, writerKeySha: sha256(writer),
        answerRevision: 0, deadline: cutoff, receipt: null as object | null };
    const revisions = new Map<number, object>([[0, { answers: {}, acceptedAt: now }]]);
    const operations = new Map<string, object>();
    const sql: string[] = [];
    let clock = beforeCutoff;
    let admitted = true;
    let pinsPresent = true;
    let correctVisual = true;
    let warnings = 0;
    let finalized = 0;
    const tx = {
        $queryRaw: async (query: { strings: readonly string[]; values?: unknown[] } | TemplateStringsArray) => {
            const text = ('strings' in query ? query.strings : query).join(' ');
            sql.push(text);
            if (text.includes('FROM "OnlineQuiz"')) return admitted ? [{ id: 'quiz', isFinalized: true }] : [];
            if (text.includes("date_trunc('milliseconds'")) return [{ now: clock }];
            if (text.includes('FOR UPDATE') || text.includes('FOR SHARE')) {
                if ('values' in query && query.values &&
                    (query.values[1] !== actor.instituteId || query.values[3] !== actor.learnerId)) return [];
                return [{ submissionId: state.submissionId }];
            }
            throw new Error(`Unexpected SQL in test: ${text}`);
        },
        assessmentDeliveryAnswerRevision: {
            findUnique: async ({ where }: { where: { submissionId_revision: { revision: number } } }) => revisions.get(where.submissionId_revision.revision),
            create: async ({ data }: { data: { revision: number } }) => {
                assert.equal(revisions.has(data.revision), false);
                revisions.set(data.revision, data);
            },
        },
        assessmentDeliveryAttempt: {
            findFirst: async ({ where }: { where: { instituteId: string; submission: { studentId: string } } }) =>
                where.instituteId === actor.instituteId && where.submission.studentId === actor.learnerId ? state : null,
            update: async ({ data }: { data: { writerKeySha?: string; writerGeneration?: object; answerRevision?: object } }) => {
                if (data.writerGeneration) state.writerGeneration++;
                if (data.writerKeySha) state.writerKeySha = data.writerKeySha;
                if (data.answerRevision) state.answerRevision++;
                return state;
            },
        },
        assessmentDeliveryOperation: {
            findUnique: async ({ where }: { where: { submissionId_operationId: { operationId: string } } }) => operations.get(where.submissionId_operationId.operationId),
            create: async ({ data }: { data: { operationId: string } }) => { operations.set(data.operationId, data); },
        },
        assessmentDeliveryReceipt: { findUnique: async () => state.receipt, create: async ({ data }: { data: { answerRevision: number } }) => {
            assert.equal(state.receipt, null);
            assert(revisions.has(data.answerRevision));
            state.receipt = data;
            return data;
        } },
        quizSubmission: {
            update: async ({ data }: { data: { autoSavedAnswers: object } }) => { submission.autoSavedAnswers = data.autoSavedAnswers; },
            updateMany: async ({ data }: { data: { submittedAt: Date } }) => {
                if (submission.submittedAt) return { count: 0 };
                submission.submittedAt = data.submittedAt;
                finalized++;
                return { count: 1 };
            },
        },
        cheatingEvent: { count: async () => warnings, create: async () => { warnings++; } },
    };
    const db = { $transaction: async (run: (fixture: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;
    const pins: AssessmentDeliveryPins = {
        verify: async (_tx, binding) => pinsPresent && binding.manifestDigest === publication.manifestSha,
        readVisual: async () => ({ data: correctVisual ? svg : Buffer.from('different'), mime: 'image/svg+xml', metadataSha256: 'c'.repeat(64) }),
    };
    return { service: createAssessmentDelivery(db, pins), state, revisions, sql, operations,
        setClock: (value: Date) => { clock = value; }, disableAdmission: () => { admitted = false; },
        dropPins: () => { pinsPresent = false; }, changeVisual: () => { correctVisual = false; },
        finalized: () => finalized };
}

test('a sealed publication is tenant-bound, ordered and limited to exact approved marks', () => {
    assert.equal(sealedManifest(manifest, manifestDigest(manifest), manifest).forms[0].questions[0].options[0].id, 'b');
    assert.throws(() => sealedManifest(manifest, manifestDigest(manifest), { ...manifest, instituteId: 'other' }), /ATTEMPT_CONTENT_UNAVAILABLE/);
    const changed = { ...manifest, totalMarkUnits: 1_251 };
    assert.throws(() => sealedManifest(changed, manifestDigest(changed), changed), /ATTEMPT_CONTENT_UNAVAILABLE/);
});

test('shared schedule vectors enforce the sealed UTC schedule for new admission only', () => {
    const vectors = JSON.parse(readFileSync(join(__dirname, 'fixtures/assessmentPublicationScheduleVectors.json'), 'utf8')) as {
        prefix: string; binding: PublicationBinding; base: object;
        cases: { id: string; schedule: object | null; acceptsEnvelope: boolean; allowsAdmission: boolean; sha256: string }[];
    };
    assert.equal(vectors.prefix, 'mathlogs-assessment-publication-v1\n');
    const envelopes = new Map<string, { value: object; sha: string }>();
    for (const vector of vectors.cases) {
        const value = vector.schedule ? { ...vectors.base, schedule: vector.schedule } : vectors.base;
        assert.equal(manifestDigest(value), vector.sha256, vector.id);
        envelopes.set(vector.id, { value, sha: vector.sha256 });
        if (!vector.acceptsEnvelope) {
            assert.throws(() => sealedManifest(value, vector.sha256, vectors.binding), /ATTEMPT_CONTENT_UNAVAILABLE/, vector.id);
        } else {
            const publication = sealedManifest(value, vector.sha256, vectors.binding);
            if (!vector.allowsAdmission) assert.throws(() => admissionSchedule(publication), /ATTEMPT_CONTENT_UNAVAILABLE/);
            else assert.equal(admissionSchedule(publication).closesAt.toISOString(), publication.schedule?.closesAt);
        }
    }
    const first = envelopes.get('exact-utc-millisecond-schedule')!;
    const rescheduled = envelopes.get('rescheduled-close')!;
    assert.throws(() => sealedManifest(rescheduled.value, first.sha, vectors.binding), /ATTEMPT_CONTENT_UNAVAILABLE/);
    const { durationMinutes, closesAt } = admissionSchedule(sealedManifest(first.value, first.sha, vectors.binding));
    assert.equal(pinnedDeadline(new Date('2026-11-27T08:00:00.000Z'), durationMinutes, closesAt).toISOString(), '2026-11-27T08:12:00.000Z');
    assert.equal(pinnedDeadline(new Date('2026-11-27T08:14:00.000Z'), durationMinutes, closesAt).getTime(), closesAt.getTime());
    assert.throws(() => pinnedDeadline(closesAt, durationMinutes, closesAt), /ATTEMPT_DEADLINE_ELAPSED/);
});

test('accepted answers are append-only and receipt replay returns the one revision committed before cutoff', async () => {
    const { service, revisions, operations, sql, state, finalized, setClock, disableAdmission } = harness();
    const save = { kind: 'answers' as const, operationId: 'save-one', generation: 1, revision: 0,
        writerKey: writer, answers: { question: 'a' } };
    assert.deepEqual(await service.write(actor, 'quiz', 'attempt', save), { answerRevision: 1, writerGeneration: 1 });
    assert.deepEqual(await service.write(actor, 'quiz', 'attempt', save), { answerRevision: 1, writerGeneration: 1 });
    await assert.rejects(service.write(actor, 'quiz', 'attempt', { ...save, answers: { question: 'b' } }), /ATTEMPT_OPERATION_CONFLICT/);
    assert.deepEqual([...revisions.keys()], [0, 1]);
    assert.equal(operations.size, 1);
    const submit = { kind: 'submit' as const, operationId: 'submit-one', generation: 1, revision: 1, writerKey: writer };
    const receipt = await service.write(actor, 'quiz', 'attempt', submit);
    setClock(new Date(cutoff.getTime() + 2_000));
    assert.deepEqual(await service.write(actor, 'quiz', 'attempt', submit), receipt);
    assert.deepEqual(await service.write(actor, 'quiz', 'attempt', { kind: 'deadline' }), receipt);
    assert.equal(finalized(), 1);
    assert.equal(state.submission.submittedAt, beforeCutoff);
    assert(sql.findIndex(query => query.includes('FOR UPDATE OF a,s')) < sql.findIndex(query => query.includes('date_trunc')));
    disableAdmission();
    await assert.rejects(service.write(actor, 'quiz', 'attempt', submit), /ATTEMPT_UNAVAILABLE/);
});

test('takeover fences the old writer and the deadline preserves the accepted revision', async () => {
    const { service, finalized, setClock, state, revisions } = harness();
    assert.deepEqual(await service.write(actor, 'quiz', 'attempt', {
        kind: 'takeover', operationId: 'new-writer', writerKey: nextWriter, generation: 1,
    }), { answerRevision: 0, writerGeneration: 2 });
    const save = { kind: 'answers' as const, operationId: 'save', writerKey: writer, generation: 1, revision: 0, answers: { question: 'a' } };
    await assert.rejects(service.write(actor, 'quiz', 'attempt', save), /ATTEMPT_WRITER_CONFLICT/);
    setClock(cutoff);
    await assert.rejects(service.write(actor, 'quiz', 'attempt', { ...save, writerKey: nextWriter, generation: 2 }), /ATTEMPT_DEADLINE_ELAPSED/);
    const later = new Date(cutoff.getTime() + 2_000);
    setClock(later);
    const result = await service.write(actor, 'quiz', 'attempt', { kind: 'deadline' });
    assert.deepEqual(result, { receipt: { id: (state.receipt as { id: string }).id, attemptId: 'attempt',
        outcome: 'DEADLINE', answerRevision: 0, finalizedAt: later } });
    assert.equal(finalized(), 1);
    assert.deepEqual([...revisions.keys()], [0]);
    assert.equal(state.submission.submittedAt, cutoff);
});

test('recovery keeps private pins out of the DTO and fails closed for missing or changed pins', async () => {
    const { service, state, revisions, dropPins, changeVisual } = harness();
    const opened = await service.recover(actor, 'quiz', 'attempt', writer);
    assert.equal(opened.submission.deadlineAt, cutoff);
    assert.equal(opened.submission.canWrite, true);
    assert.deepEqual(opened.quiz.questions[0].optionIds, ['b', 'a']);
    assert.equal('grading' in opened.quiz.questions[0], false);
    assert.equal('sha256' in opened.quiz.questions[0].visuals[0], false);
    changeVisual();
    await assert.rejects(service.visual(actor, 'quiz', 'attempt', 'question', 'diagram'), /ATTEMPT_CONTENT_UNAVAILABLE/);
    dropPins();
    await assert.rejects(service.recover(actor, 'quiz', 'attempt'), /ATTEMPT_CONTENT_UNAVAILABLE/);
    assert.equal(state.submission.submittedAt, null);
    assert.equal(revisions.size, 1);
});

test('receipt reads survive unavailable pins but retain current learner scope and make no writes', async () => {
    const { service, state, revisions, operations, finalized, dropPins, disableAdmission } = harness();
    await assert.rejects(service.receipt(actor, 'quiz', 'attempt'), /ATTEMPT_UNAVAILABLE/);
    const result = await service.write(actor, 'quiz', 'attempt', {
        kind: 'submit', operationId: 'receipt-submit', writerKey: writer, generation: 1, revision: 0,
    });
    dropPins();
    await assert.rejects(service.recover(actor, 'quiz', 'attempt'), /ATTEMPT_CONTENT_UNAVAILABLE/);
    assert.deepEqual(await service.receipt(actor, 'quiz', 'attempt'), result);
    assert.deepEqual(await service.receipt(actor, 'quiz', 'attempt'), result);
    assert.equal(finalized(), 1);
    assert.equal(revisions.size, 1);
    assert.equal(operations.size, 0);
    assert.equal(state.answerRevision, 0);
    await assert.rejects(service.receipt({ ...actor, learnerId: 'other' }, 'quiz', 'attempt'), /ATTEMPT_UNAVAILABLE/);
    await assert.rejects(service.receipt({ ...actor, instituteId: 'other' }, 'quiz', 'attempt'), /ATTEMPT_UNAVAILABLE/);
    disableAdmission();
    await assert.rejects(service.receipt(actor, 'quiz', 'attempt'), /ATTEMPT_UNAVAILABLE/);
});

test('private PostgreSQL enforces scoped pins, append-only answers and one receipt across workers', {
    skip: process.env.ASSESSMENT_DELIVERY_REVIEW_FIXTURE !== '1',
}, async () => {
    const { db, url } = await openAssessmentDeliveryFixture();
    const peer = new PrismaClient({ datasourceUrl: url.href });
    const key = `assessment-fixture-${randomUUID()}`;
    const instituteId = `${key}-institute`;
    const studentId = `${key}-student`;
    const batchId = `${key}-batch`;
    const quizId = `${key}-quiz`;
    const publicationId = `${key}-publication`;
    const principal = { learnerId: studentId, instituteId };
    const scheduleEnd = new Date(Date.now() + 120_000);
    const sealed = { ...manifest, instituteId, quizId, schedule: {
        durationMinutes: 10, opensAt: null, closesAt: scheduleEnd.toISOString(),
    } };
    const digest = manifestDigest(sealed);
    const resolver: AssessmentDeliveryPins = { verify: async (_tx, binding) => binding.manifestDigest === digest,
        readVisual: async () => ({ data: svg, mime: 'image/svg+xml', metadataSha256: 'c'.repeat(64) }) };
    try {
        await db.$transaction(async tx => {
            await tx.institute.create({ data: { id: instituteId, name: 'Synthetic assessment institute' } });
            await tx.institute.create({ data: { id: `${key}-other`, name: 'Synthetic separate institute' } });
            await tx.batch.create({ data: { id: batchId, name: 'Synthetic batch', instituteId } });
            await tx.student.create({ data: { id: studentId, name: 'Synthetic learner', parentName: 'Fixture guardian',
                parentWhatsapp: '+0000000000', instituteId, batchId, status: 'ACTIVE' } });
            await tx.enrollment.create({ data: { instituteId, batchId, studentId, startedAt: new Date(Date.now() - 60_000) } });
            await tx.onlineQuiz.create({ data: { id: quizId, instituteId, batchId, title: 'Synthetic scheduled quiz',
                totalMarks: 1.25, isPublic: false, isFinalized: true, timeLimitMins: 1,
                availableFrom: new Date(Date.now() + 180_000), availableUntil: new Date(Date.now() + 240_000) } });
            await tx.onlineQuiz.create({ data: { id: `${quizId}-other`, instituteId, batchId, title: 'Synthetic other quiz',
                totalMarks: 1.25, isPublic: false } });
            await tx.assessmentDeliveryPublication.create({ data: { id: publicationId, quizId, instituteId,
                revision: 1, sourceDraftVersion: 2, publishedAt: new Date(), manifest: sealed, manifestSha: digest } });
            await tx.assessmentDeliveryCurrentPublication.create({ data: { quizId, instituteId, revision: 1 } });
            await tx.assessmentDeliveryPublication.create({ data: { id: `${publicationId}-other`, quizId: `${quizId}-other`, instituteId,
                revision: 1, sourceDraftVersion: 2, publishedAt: new Date(), manifest: sealed, manifestSha: digest } });
            await tx.quizSubmission.create({ data: { id: `${key}-other-submission`, quizId: `${quizId}-other`, studentId } });
        });
        const sqlState = (code: string) => (error: unknown) => !!error && typeof error === 'object' &&
            'meta' in error && (error.meta as { code?: string })?.code === code;
        await assert.rejects(db.$executeRaw`
            INSERT INTO "AssessmentDeliveryPublication" (id,"instituteId","quizId",revision,"sourceDraftVersion",manifest,"manifestSha","publishedAt")
            VALUES (${`${publicationId}-foreign`}, ${`${key}-other`}, ${quizId}, 1, 2, '{}'::jsonb, ${digest}, clock_timestamp())
        `, sqlState('23503'));
        const otherSubmission = `${key}-other-submission`;
        const pin = (q: string, p: string, tx: Pick<PrismaClient, '$executeRaw'> = db) => tx.$executeRaw`
            INSERT INTO "AssessmentDeliveryAttempt" ("submissionId","quizId","publicationId","instituteId","formId","manifestSha",deadline,"writerKeySha")
            VALUES (${otherSubmission}, ${q}, ${p}, ${instituteId}, 'form', ${digest}, ${scheduleEnd}, ${sha256(writer)})`;
        await assert.rejects(pin(quizId, publicationId), sqlState('23503'));
        await assert.rejects(pin(`${quizId}-other`, publicationId), sqlState('23503'));
        await assert.rejects(db.$transaction(async tx => {
            await pin(`${quizId}-other`, `${publicationId}-other`, tx);
            await tx.$executeRaw`SET CONSTRAINTS "AssessmentDeliveryAttempt_submissionId_answerRevision_fkey" IMMEDIATE`;
        }), sqlState('23503'));

        const a = createAssessmentDelivery(db, resolver);
        const b = createAssessmentDelivery(peer, resolver);
        const [one, two] = await Promise.all([a.start(principal, quizId, writer, true), b.start(principal, quizId, nextWriter, true)]);
        const id = one.submission.id;
        assert.equal(two.submission.id, id);
        assert.equal(one.submission.deadlineAt.getTime(), scheduleEnd.getTime());
        assert.notEqual(one.submission.canWrite, two.submission.canWrite);
        await db.onlineQuiz.update({ where: { id: quizId }, data: { timeLimitMins: 60, availableUntil: new Date(Date.now() + 180_000) } });
        assert.equal((await a.recover(principal, quizId, id)).submission.deadlineAt.getTime(), scheduleEnd.getTime());
        await b.write(principal, quizId, id, { kind: 'takeover', writerKey: nextWriter, generation: 1, operationId: randomUUID() });
        await assert.rejects(a.write(principal, quizId, id, { kind: 'answers', writerKey: writer, generation: 1,
            operationId: randomUUID(), revision: 0, answers: { question: 'a' } }), /ATTEMPT_WRITER_CONFLICT/);
        await b.write(principal, quizId, id, { kind: 'answers', writerKey: nextWriter, generation: 2,
            operationId: randomUUID(), revision: 0, answers: { question: 'b' } });
        const submit = { kind: 'submit' as const, writerKey: nextWriter, generation: 2, revision: 1, operationId: randomUUID() };
        const [first, retry] = await Promise.all([a.write(principal, quizId, id, submit), b.write(principal, quizId, id, submit)]);
        assert.deepEqual(first, retry);
        const restarted = await promisify(execFile)(process.execPath, [
            '--import', 'tsx', join(__dirname, 'fixtures/readAssessmentReceipt.ts'),
            instituteId, studentId, quizId, id,
        ], { timeout: 10_000, maxBuffer: 16_384 });
        assert.deepEqual(JSON.parse(restarted.stdout), JSON.parse(JSON.stringify(first)));
        const stored = await db.assessmentDeliveryReceipt.findUniqueOrThrow({ where: { submissionId: id }, include: { acceptedAnswers: true } });
        assert.equal(stored.answerRevision, 1);
        assert.deepEqual(stored.acceptedAnswers.answers, { question: 'b' });
        assert.equal(await db.assessmentDeliveryAnswerRevision.count({ where: { submissionId: id } }), 2);
        await assert.rejects(db.$executeRaw`DELETE FROM "AssessmentDeliveryAnswerRevision" WHERE "submissionId"=${id} AND revision=0`, sqlState('42501'));
        await assert.rejects(db.$executeRaw`DELETE FROM "AssessmentDeliveryReceipt" WHERE "submissionId"=${id}`, sqlState('42501'));
        await assert.rejects(db.$executeRaw`DELETE FROM "QuizSubmission" WHERE id=${id}`, sqlState('42501'));
    } finally {
        // Review fixtures are disposable. Ordinary application SQL cannot delete the retained history.
        await Promise.all([db.$disconnect(), peer.$disconnect()]);
    }
});
