import { issueLearnerSession, learnerSessionClaims } from '../src/services/learnerSessionService';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import { createAssessmentDelivery, type AssessmentDeliveryPins } from '../src/services/assessmentDeliveryService';
import { jsonSha, manifestDigest, sealedManifest, type PublishedManifest } from '../src/services/assessmentDeliveryContract';
import { openAssessmentDeliveryFixture } from './fixtures/assessmentDeliveryFixture';
import { fixtureReads, formFor, loadSealedReader } from './fixtures/sealedAssessmentPins';

test('existing learner UI recovers pinned attempts and receipts over private Express and PostgreSQL', {
    skip: process.env.ASSESSMENT_DELIVERY_BROWSER !== '1', timeout: 115_000,
}, async () => {
    assert.equal(process.env.ASSESSMENT_DELIVERY_ENABLED, 'true');
    assert.equal(process.env.ASSESSMENT_DELIVERY_ADMISSION_ENABLED, 'true');
    assert.equal(process.env.DOTENV_CONFIG_PATH, '/dev/null');
    assert.equal(process.env.REDIS_URL, 'redis://127.0.0.1:1');
    const signingKey = process.env.JWT_SECRET;
    assert(signingKey && signingKey.startsWith('fixture-only-assessment-browser-'));
    const createSealedPublicationPins = await loadSealedReader();
    const { db, url } = await openAssessmentDeliveryFixture();
    try {
        assert.equal(process.env.DATABASE_URL, url.href);
        const slug = `fixture-m2-browser-${randomUUID()}`;
        const instituteId = slug, quiz = `${slug}-quiz`, batchId = `${slug}-batch`;
        const learnerId = `${slug}-learner`, freshId = `${slug}-fresh`, legacy = `${slug}-legacy`;
        const phone = '0000000000';
        const originalForm = formFor('original-form', instituteId);
        const replacementForm = formFor('replacement-form', instituteId);
        const cutoff = new Date(Date.now() + 300_000).toISOString();

        function publication(version: number, sample: typeof originalForm) {
            const binding = { instituteId, quizId: quiz, publicationVersion: version, sourceDraftVersion: version };
            const manifest: PublishedManifest = { version: 1, ...binding, title: `Synthetic publication ${version}`,
                pointScale: 1000, totalMarkUnits: 1250, forms: [sample.form], schedule: {
                    durationMinutes: 10, opensAt: null, closesAt: new Date(Date.parse(cutoff) + (version - 1) * 60_000).toISOString(),
                } };
            const digest = manifestDigest(manifest);
            const id = `${slug}-publication-${version}`;
            const reads = fixtureReads({ ...binding, manifestDigest: digest }, id, [sample]);
            const pins = createSealedPublicationPins({ enabled: true, store: reads.store, sealedManifest, jsonSha });
            return { id, reads, pins, data: { id, quizId: quiz, instituteId, revision: version, sourceDraftVersion: version,
                manifest, manifestSha: digest, publishedAt: new Date() } };
        }
        const original = publication(1, originalForm);
        const replacement = publication(2, replacementForm);
        const pinsByVersion = new Map([[1, original.pins], [2, replacement.pins]]);
        const pins: AssessmentDeliveryPins = {
            verify: async (tx, pin, form) => await pinsByVersion.get(pin.publicationVersion)?.verify(tx, pin, form) ?? false,
            readVisual: async (tx, pin, visual) => await pinsByVersion.get(pin.publicationVersion)?.readVisual(tx, pin, visual) ?? null,
        };

        await db.$transaction(async tx => {
            await tx.institute.create({ data: { id: instituteId, slug, name: 'Synthetic browser institute' } });
            await tx.batch.create({ data: { id: batchId, instituteId, name: 'Synthetic batch' } });
            for (const [id, parentWhatsapp] of [[learnerId, phone], [freshId, '0000000001']]) {
                await tx.student.create({ data: { id, batchId, instituteId, parentWhatsapp, name: 'Synthetic learner',
                    parentName: 'Synthetic guardian', status: 'ACTIVE' } });
                await tx.enrollment.create({ data: { batchId, studentId: id, instituteId, startedAt: new Date(Date.now() - 60_000) } });
            }
            await tx.onlineQuiz.createMany({ data: [
                { id: quiz, instituteId, batchId, title: 'Mutable quiz title', isFinalized: true, isPublic: false, totalMarks: 1.25 },
                { id: legacy, instituteId, batchId, title: 'Synthetic legacy quiz', isFinalized: true, isPublic: false, totalMarks: 1, timeLimitMins: 10 },
            ] });
            await tx.quizQuestion.create({ data: { id: `${slug}-legacy-question`, quizId: legacy, questionText: 'Synthetic legacy question',
                options: ['Legacy option A', 'Legacy option B'], correctOption: 'Legacy option A', orderIndex: 0 } });
            await tx.assessmentDeliveryPublication.createMany({ data: [original.data, replacement.data] });
            await tx.assessmentDeliveryCurrentPublication.create({ data: { quizId: quiz, instituteId, revision: 1 } });
        });

        const service = createAssessmentDelivery(db, pins);
        const initialToken = await issueLearnerSession(db, learnerId, instituteId);
        const actor = learnerSessionClaims(`Bearer ${initialToken}`);
        const freshAccess = await issueLearnerSession(db, freshId, instituteId);
        const staleWriter = randomUUID();
        const opened = await service.start(actor, quiz, staleWriter, true);
        assert(opened.submission);
        const attempt = opened.submission.id;
        const question = originalForm.form.questions[0].id;
        const answers = { [question]: 'option-b' };
        await service.write(actor, quiz, attempt, { kind: 'answers', revision: 0, generation: 1,
            writerKey: staleWriter, operationId: randomUUID(), answers });

        const originalAnswer = await db.assessmentDeliveryAnswerRevision.findUniqueOrThrow({
            where: { submissionId_revision: { submissionId: attempt, revision: 1 } },
        });
        let delivery: string | undefined;
        const whatsapp = require.resolve('../src/utils/whatsapp');
        const logger = require.resolve('../src/utils/secureLogger');
        const originals = [whatsapp, logger].map(file => ({ file, exports: require(file) }));
        require.cache[whatsapp]!.exports = { ...originals[0].exports,
            sendOtpWhatsApp: async (recipient: string, code: string) => {
                assert.equal(recipient, phone);
                assert.equal(delivery, undefined);
                assert.match(code, /^\d{6}$/);
                delivery = code;
                return true;
            },
        };
        require.cache[logger]!.exports = { ...originals[1].exports,
            secureLogger: { ...originals[1].exports.secureLogger, info: () => {} },
        };
        try {
            const { createApp } = await import('../src/index');
            const { prisma } = await import('../src/prisma');
            const app = createApp({ assessmentDeliveryPins: pins });
            app.set('trust proxy', false);
            const server = app.listen(0, '127.0.0.1');
            try {
                await once(server, 'listening');
                const address = server.address();
                assert(address && typeof address === 'object' && address.address === '127.0.0.1');
                const shortAccess = () => jwt.sign({ studentId: learnerId, instituteId, sid: actor.sessionId, role: 'STUDENT',
                    sessionPurpose: 'STUDENT_PORTAL' }, signingKey, { expiresIn: 18 });
                const { runPinnedLearnerBrowser } = require('../../backend/scripts/pinned_learner_browser_fixture.cjs');
                const result = await runPinnedLearnerBrowser({
                    express: `http://127.0.0.1:${address.port}`, slug, quiz, legacy, attempt, phone, cutoff, answers,
                    staleWriter, originalPrompt: originalForm.form.questions[0].prompt, originalDiagram: originalForm.asset.alt,
                    replacementPrompt: replacementForm.form.questions[0].prompt,
                    replacementCutoff: replacement.data.manifest.schedule?.closesAt,
                    shortToken: shortAccess, freshToken: () => freshAccess,
                    playwright: process.env.ASSESSMENT_BROWSER_PLAYWRIGHT,
                    chromium: process.env.ASSESSMENT_BROWSER_CHROMIUM,
                    takeOtp: () => { assert(delivery); const code = delivery; delivery = undefined; return code; },
                    replaceAndBreakPin: async () => {
                        await db.$transaction(async tx => {
                            await tx.assessmentDeliveryCurrentPublication.update({ where: { quizId: quiz }, data: { revision: 2 } });
                            await tx.onlineQuiz.update({ where: { id: quiz }, data: { timeLimitMins: 99 } });
                        });
                        original.reads.inject('missing-visual-metadata');
                    },
                    corruptPin: () => original.reads.inject('corrupt-question'),
                    restorePin: () => original.reads.inject('none'),
                });

                const stored = await db.assessmentDeliveryAttempt.findUniqueOrThrow({
                    where: { submissionId: attempt }, include: { receipt: true, submission: true },
                });
                assert(stored.receipt);
                assert.equal(stored.receipt.id, result.receiptId);
                assert.equal(stored.receipt.answerRevision, 1);
                assert.equal(stored.publicationId, original.id);
                assert.equal(stored.deadline.toISOString(), cutoff);
                assert.equal(stored.submission.score, null);
                assert.equal(await db.quizAnswer.count({ where: { submissionId: attempt } }), 0);
                assert.deepEqual(await db.assessmentDeliveryAnswerRevision.findMany({
                    where: { submissionId: attempt, revision: { gt: 0 } },
                }), [originalAnswer]);
                assert.equal(await db.assessmentDeliveryAttempt.count({ where: { quizId: quiz, publicationId: replacement.id } }), 1);
                assert.equal(await db.assessmentDeliveryAttempt.count({ where: { quizId: legacy } }), 0);
                console.log('M2_BROWSER_RESULT=' + JSON.stringify({ ...result, receiptId: undefined, receiptPersisted: true,
                    acceptedRevisionUnchanged: true, noScoring: true }));
            } finally {
                try {
                    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
                } finally { await prisma.$disconnect(); }
            }
        } finally {
            for (const original of originals) require.cache[original.file]!.exports = original.exports;
        }
    } finally { await db.$disconnect(); }
});
