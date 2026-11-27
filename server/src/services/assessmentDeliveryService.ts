import { lockLearnerSession, type LearnerSessionActor } from './learnerSessionService';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import {
    admissionSchedule, checkedAnswers, DeliveryError, isPinnedDelivery, jsonSha, missingContent, pinnedDeadline,
    MAX_QUIZ_INTEGRITY_WARNINGS, PINNED_DELIVERY_MARKER, publicQuestions, sealedManifest, sha256, unavailable,
} from './assessmentDeliveryContract';
import type { DeliveredForm, PublicationBinding, VisualPin } from './assessmentDeliveryContract';

export type Learner = LearnerSessionActor;
type AnswerMap = Record<string, string | string[]>;
export type AttemptWrite =
    | { kind: 'answers'; operationId: string; writerKey: string; generation: number; revision: number; answers: AnswerMap }
    | { kind: 'takeover'; operationId: string; writerKey: string; generation: number }
    | { kind: 'submit'; operationId: string; writerKey: string; generation: number; revision: number }
    | { kind: 'integrity'; operationId: string; writerKey: string; generation: number; eventType: string }
    | { kind: 'deadline' };

type Tx = Prisma.TransactionClient;
type State = NonNullable<Awaited<ReturnType<typeof readState>>>;
type QuizScope = { id: string; isFinalized: boolean };
type PinContext = PublicationBinding & { manifestDigest: string };
type ExpiryCursor = { deadline: Date; id: string };
export interface AssessmentDeliveryPins {
    /** Verify exact tenant-bound revisions and canonical digests. No authoring or writes. */
    verify(tx: Tx, context: PinContext, form: DeliveredForm): Promise<boolean>;
    readVisual(tx: Tx, context: PinContext, visual: VisualPin): Promise<{
        data: Buffer; mime: 'image/png' | 'image/webp' | 'image/svg+xml'; metadataSha256: string;
    } | null>;
}

const staleRevision = () => new DeliveryError(409, 'ANSWER_REVISION_CONFLICT');
const staleWriter = () => new DeliveryError(409, 'ATTEMPT_WRITER_CONFLICT');
const closed = () => new DeliveryError(409, 'ATTEMPT_DEADLINE_ELAPSED');
const finalized = () => new DeliveryError(409, 'ATTEMPT_FINALIZED');
const legacyRequired = () => new DeliveryError(409, 'LEGACY_ATTEMPT_REQUIRED');
const integrityLocked = () => new DeliveryError(403, 'ATTEMPT_LOCKED');

async function admit(tx: Tx, actor: Learner, quizId: string): Promise<QuizScope> {
    await lockLearnerSession(tx, actor);
    const rows = await tx.$queryRaw<QuizScope[]>`
        SELECT q.id, q."isFinalized"
        FROM "OnlineQuiz" q
        JOIN "Institute" i ON i.id=q."instituteId" AND i.status='ACTIVE'
        JOIN "Student" s ON s.id=${actor.learnerId} AND s."instituteId"=i.id AND s.status='ACTIVE'
        JOIN "Enrollment" e ON e."studentId"=s.id AND e."instituteId"=i.id AND e.status='ACTIVE'
        JOIN "Batch" b ON b.id=e."batchId" AND b."instituteId"=i.id
        WHERE q.id=${quizId} AND i.id=${actor.instituteId} AND NOT q."isPublic"
          AND e."startedAt" <= (clock_timestamp() AT TIME ZONE 'UTC')
          AND (e."endedAt" IS NULL OR e."endedAt" > (clock_timestamp() AT TIME ZONE 'UTC'))
          AND (q."batchId"=b.id OR EXISTS (
            SELECT 1 FROM "_OnlineQuizBatches" qb WHERE qb."A"=b.id AND qb."B"=q.id FOR SHARE
          ))
        ORDER BY e.id LIMIT 1 FOR SHARE OF q,i,s,e,b`;
    if (!rows[0]) throw unavailable();
    return rows[0];
}

async function wallClock(tx: Tx): Promise<Date> {
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS now`;
    return clock.now;
}

function readState(tx: Tx, attemptId: string, quizId: string, actor: Learner) {
    return tx.assessmentDeliveryAttempt.findFirst({
        where: { submissionId: attemptId, instituteId: actor.instituteId,
            submission: { quizId, studentId: actor.learnerId },
            publication: { quizId, instituteId: actor.instituteId } },
        include: { submission: true, publication: true, receipt: true },
    });
}

async function lockOwnedAttempt(tx: Tx, actor: Learner, quizId: string, attemptId: string, write: boolean): Promise<void> {
    const lockMode = write ? Prisma.sql`FOR UPDATE OF a,s` : Prisma.sql`FOR SHARE OF a,s`;
    const lock = await tx.$queryRaw<{ submissionId: string }[]>(Prisma.sql`
        SELECT a."submissionId" FROM "AssessmentDeliveryAttempt" a
        JOIN "QuizSubmission" s ON s.id=a."submissionId"
        WHERE a."submissionId"=${attemptId} AND a."instituteId"=${actor.instituteId}
          AND s."quizId"=${quizId} AND s."studentId"=${actor.learnerId}
        ${lockMode}`);
    if (!lock.length) throw unavailable();
}

async function lockAttempt(tx: Tx, actor: Learner, quizId: string, attemptId: string, write: boolean): Promise<State> {
    await lockOwnedAttempt(tx, actor, quizId, attemptId, write);
    const state = await readState(tx, attemptId, quizId, actor);
    if (!state) throw unavailable();
    return state;
}

function publicationContext(row: State['publication']): PinContext {
    return { instituteId: row.instituteId, quizId: row.quizId, publicationVersion: row.revision,
        sourceDraftVersion: row.sourceDraftVersion, manifestDigest: row.manifestSha };
}

async function verifiedForm(tx: Tx, pins: AssessmentDeliveryPins, state: State) {
    if (!isPinnedDelivery(state.submission.shuffledQuestions) || state.publication.manifestSha !== state.manifestSha) throw missingContent();
    const context = publicationContext(state.publication);
    const manifest = sealedManifest(state.publication.manifest, state.manifestSha, context);
    const form = manifest.forms.find(item => item.id === state.formId);
    if (!form || !await pins.verify(tx, context, form)) throw missingContent();
    return { context, manifest, form };
}

function publicReceipt(receipt: Pick<NonNullable<State['receipt']>, 'id' | 'submissionId' | 'outcome' | 'answerRevision' | 'finalizedAt'>) {
    return { id: receipt.id, attemptId: receipt.submissionId, outcome: receipt.outcome,
        answerRevision: receipt.answerRevision, finalizedAt: receipt.finalizedAt };
}

async function readProjection(tx: Tx, pins: AssessmentDeliveryPins, state: State, writerKey?: string) {
    const { manifest, form } = await verifiedForm(tx, pins, state);
    const now = await wallClock(tx);
    if (!state.receipt && now >= state.deadline) throw closed();
    const cheatingWarnings = await tx.cheatingEvent.count({ where: { submissionId: state.submissionId } });
    if (!state.receipt && cheatingWarnings >= MAX_QUIZ_INTEGRITY_WARNINGS) throw integrityLocked();
    const accepted = await tx.assessmentDeliveryAnswerRevision.findUnique({ where: {
        submissionId_revision: { submissionId: state.submissionId, revision: state.answerRevision },
    } });
    if (!accepted) throw missingContent();
    // Never include the sealed grading rules, private digests or writer key.
    return {
        deliveryVersion: 1,
        serverNow: now,
        quiz: { id: state.submission.quizId, title: manifest.title,
            timeLimitMins: Math.ceil((state.deadline.getTime() - state.submission.startedAt.getTime()) / 60_000),
            totalMarks: manifest.totalMarkUnits / manifest.pointScale,
            questions: publicQuestions(form, manifest.pointScale) },
        submission: { id: state.submissionId, startedAt: state.submission.startedAt, deadlineAt: state.deadline,
            submittedAt: state.submission.submittedAt, score: null, autoSavedAnswers: accepted.answers,
            answerRevision: state.answerRevision, writerGeneration: state.writerGeneration, cheatingWarnings,
            canWrite: !!writerKey && sha256(writerKey) === state.writerKeySha },
        receipt: state.receipt ? publicReceipt(state.receipt) : null,
    };
}

async function finalize(tx: Tx, state: State, at: Date, manual?: { operationId: string; requestSha: string }) {
    const submittedAt = manual ? at : state.deadline;
    const updated = await tx.quizSubmission.updateMany({ where: { id: state.submissionId, submittedAt: null },
        data: { submittedAt } });
    if (updated.count !== 1) throw finalized();
    const receipt = await tx.assessmentDeliveryReceipt.create({ data: {
        submissionId: state.submissionId, id: randomUUID(), answerRevision: state.answerRevision,
        writerGeneration: state.writerGeneration, outcome: manual ? 'MANUAL' : 'DEADLINE', finalizedAt: at,
        ...manual,
    } });
    return { receipt: publicReceipt(receipt) };
}

// A committed acknowledgment remains readable when content storage is unavailable.
// Keep current eligibility and attempt ownership checks, without loading any content.
export function readAssessmentReceipt(db: PrismaClient, actor: Learner, quizId: string, attemptId: string) {
    return db.$transaction(async tx => {
        await admit(tx, actor, quizId);
        await lockOwnedAttempt(tx, actor, quizId, attemptId, false);
        const receipt = await tx.assessmentDeliveryReceipt.findUnique({ where: { submissionId: attemptId },
            select: { id: true, submissionId: true, outcome: true, answerRevision: true, finalizedAt: true } });
        if (!receipt) throw unavailable();
        return { receipt: publicReceipt(receipt) };
    });
}

export function createAssessmentDelivery(db: PrismaClient, pins: AssessmentDeliveryPins) {
    return {
        current: (actor: Learner, quizId: string, allowNew: boolean, writerKey?: string) => db.$transaction(async tx => {
            await lockLearnerSession(tx, actor);
            const existing = await tx.quizSubmission.findUnique({ where: { quizId_studentId: { quizId, studentId: actor.learnerId } },
                select: { id: true, shuffledQuestions: true } });
            if (existing) {
                if (!isPinnedDelivery(existing.shuffledQuestions)) return { deliveryVersion: null };
                await admit(tx, actor, quizId);
                const state = await lockAttempt(tx, actor, quizId, existing.id, false);
                if (state.receipt) return { deliveryVersion: 1, receipt: publicReceipt(state.receipt) };
                return readProjection(tx, pins, state, writerKey);
            }
            if (!allowNew) return { deliveryVersion: null };
            const current = await tx.assessmentDeliveryCurrentPublication.findUnique({ where: { quizId }, include: { publication: true } });
            if (!current || current.instituteId !== actor.instituteId) return { deliveryVersion: null };
            await admit(tx, actor, quizId);
            const publication = current.publication;
            if (publication.publishedAt > (await wallClock(tx))) throw unavailable();
            const manifest = sealedManifest(publication.manifest, publication.manifestSha, publicationContext(publication));
            const schedule = admissionSchedule(manifest);
            return { deliveryVersion: 1, quiz: { id: quizId, title: manifest.title,
                timeLimitMins: schedule.durationMinutes, totalMarks: manifest.totalMarkUnits / manifest.pointScale,
                availableFrom: schedule.opensAt, availableUntil: schedule.closesAt,
                questions: manifest.forms[0].questions.map(q => ({ id: q.id, questionText: '', options: [], marks: q.markUnits / manifest.pointScale })) },
                submission: null, receipt: null };
        }),

        start: (actor: Learner, quizId: string, writerKey: string, allowNew: boolean) => db.$transaction(async tx => {
            const quiz = await admit(tx, actor, quizId);
            const existing = await tx.quizSubmission.findUnique({ where: { quizId_studentId: { quizId, studentId: actor.learnerId } },
                select: { id: true, shuffledQuestions: true } });
            if (existing) {
                if (!isPinnedDelivery(existing.shuffledQuestions)) throw legacyRequired();
                const state = await lockAttempt(tx, actor, quizId, existing.id, false);
                if (state.receipt) return { deliveryVersion: 1, receipt: publicReceipt(state.receipt) };
                return readProjection(tx, pins, state, writerKey);
            }
            if (!allowNew) throw legacyRequired();
            const current = await tx.assessmentDeliveryCurrentPublication.findUnique({ where: { quizId }, include: { publication: true } });
            if (!current || current.instituteId !== actor.instituteId) throw legacyRequired();
            const publication = current.publication;
            const context = publicationContext(publication);
            const manifest = sealedManifest(publication.manifest, publication.manifestSha, context);
            const schedule = admissionSchedule(manifest);
            const now = await wallClock(tx);
            if (!quiz.isFinalized || publication.publishedAt > now ||
                (schedule.opensAt && schedule.opensAt > now)) throw new DeliveryError(409, 'ASSESSMENT_NOT_OPEN');
            const deadline = pinnedDeadline(now, schedule.durationMinutes, schedule.closesAt);
            const form = manifest.forms[parseInt(sha256(`${publication.id}:${actor.learnerId}`).slice(0, 8), 16) % manifest.forms.length];
            const id = randomUUID();
            const inserted = await tx.quizSubmission.createMany({ skipDuplicates: true, data: {
                id, quizId, studentId: actor.learnerId, startedAt: now, shuffledQuestions: PINNED_DELIVERY_MARKER,
            } });
            if (inserted.count) {
                await tx.assessmentDeliveryAttempt.create({ data: { submissionId: id, quizId, publicationId: publication.id,
                    instituteId: actor.instituteId, manifestSha: publication.manifestSha, formId: form.id, deadline,
                    writerKeySha: sha256(writerKey) } });
                await tx.assessmentDeliveryAnswerRevision.create({ data: {
                    submissionId: id, revision: 0, answers: {}, acceptedAt: now,
                } });
            }
            const committed = await tx.quizSubmission.findUniqueOrThrow({ where: { quizId_studentId: { quizId, studentId: actor.learnerId } },
                select: { id: true, shuffledQuestions: true } });
            if (!isPinnedDelivery(committed.shuffledQuestions)) throw legacyRequired();
            return readProjection(tx, pins, await lockAttempt(tx, actor, quizId, committed.id, false), writerKey);
        }),

        recover: (actor: Learner, quizId: string, attemptId: string, writerKey?: string) => db.$transaction(async tx => {
            await admit(tx, actor, quizId);
            return readProjection(tx, pins, await lockAttempt(tx, actor, quizId, attemptId, false), writerKey);
        }),

        receipt: (actor: Learner, quizId: string, attemptId: string) => readAssessmentReceipt(db, actor, quizId, attemptId),

        visual: (actor: Learner, quizId: string, attemptId: string, questionId: string, visualId: string) => db.$transaction(async tx => {
            await admit(tx, actor, quizId);
            const state = await lockAttempt(tx, actor, quizId, attemptId, false);
            const { context, form } = await verifiedForm(tx, pins, state);
            if (!state.receipt && (await wallClock(tx)) >= state.deadline) throw closed();
            const pin = form.questions.find(q => q.id === questionId)?.visuals.find(v => v.id === visualId);
            if (!pin) throw unavailable();
            const asset = await pins.readVisual(tx, context, pin);
            if (!asset || asset.data.length === 0 || asset.data.length > 512_000 ||
                !['image/png', 'image/webp', 'image/svg+xml'].includes(asset.mime) || asset.metadataSha256 !== pin.metadataSha256 ||
                createHash('sha256').update(asset.data).digest('hex') !== pin.sha256) throw missingContent();
            return asset;
        }),

        // Internal scheduler only. Learner reads never finalize an attempt.
        expireBatch: async (cursor?: ExpiryCursor) => {
            const after = cursor ? Prisma.sql`AND (a.deadline, a."submissionId") > (${cursor.deadline}, ${cursor.id})` : Prisma.empty;
            const due = await db.$queryRaw<(ExpiryCursor & Learner & { quizId: string })[]>(Prisma.sql`
                SELECT a.deadline, a."submissionId" AS id, a."instituteId", s."studentId" AS "learnerId", s."quizId"
                FROM "AssessmentDeliveryAttempt" a JOIN "QuizSubmission" s ON s.id=a."submissionId"
                WHERE s."submittedAt" IS NULL AND a.deadline <= clock_timestamp() ${after}
                ORDER BY a.deadline, a."submissionId" LIMIT 20`);
            let missing = 0;
            for (const item of due) {
                await db.$transaction(async tx => {
                    const lock = await tx.$queryRaw<{ id: string }[]>`
                        SELECT s.id FROM "QuizSubmission" s INNER JOIN "AssessmentDeliveryAttempt" a ON a."submissionId"=s.id
                        WHERE s.id=${item.id} AND s."submittedAt" IS NULL FOR UPDATE OF a,s SKIP LOCKED`;
                    if (!lock.length) return;
                    const state = await readState(tx, item.id, item.quizId, item);
                    if (!state || state.receipt) return;
                    await verifiedForm(tx, pins, state);
                    const now = await wallClock(tx);
                    if (now >= state.deadline) await finalize(tx, state, now);
                }).catch((error: unknown) => {
                    if (!(error instanceof DeliveryError) || error.code !== 'ATTEMPT_CONTENT_UNAVAILABLE') throw error;
                    missing += 1;
                });
            }
            const last = due.length === 20 ? due[due.length - 1] : undefined;
            return { next: last ? { deadline: last.deadline, id: last.id } : undefined, missing };
        },

        write: (actor: Learner, quizId: string, attemptId: string, input: AttemptWrite) => db.$transaction(async tx => {
            await admit(tx, actor, quizId);
            const state = await lockAttempt(tx, actor, quizId, attemptId, true);

            const digest = jsonSha(input);
            if (state.receipt && input.kind === 'deadline') return { receipt: publicReceipt(state.receipt) };
            if (input.kind === 'submit' && state.receipt?.operationId === input.operationId && state.receipt.requestSha === digest) {
                return { receipt: publicReceipt(state.receipt) };
            }
            if (input.kind !== 'deadline') {
                const existing = await tx.assessmentDeliveryOperation.findUnique({ where: {
                    submissionId_operationId: { submissionId: attemptId, operationId: input.operationId },
                } });
                if (existing) {
                    if (existing.requestSha !== digest) throw new DeliveryError(409, 'ATTEMPT_OPERATION_CONFLICT');
                    return existing.response;
                }
            }
            if (state.receipt || state.submission.submittedAt) throw finalized();
            if (input.kind === 'deadline') {
                const now = await wallClock(tx);
                if (now < state.deadline) throw new DeliveryError(409, 'ATTEMPT_DEADLINE_ACTIVE');
                await verifiedForm(tx, pins, state);
                return finalize(tx, state, await wallClock(tx));
            }
            if (input.generation !== state.writerGeneration) throw staleWriter();
            const { form } = await verifiedForm(tx, pins, state);
            if (input.kind !== 'takeover' && sha256(input.writerKey) !== state.writerKeySha) throw staleWriter();
            if ((input.kind === 'answers' || input.kind === 'submit') && input.revision !== state.answerRevision) throw staleRevision();
            const warnings = await tx.cheatingEvent.count({ where: { submissionId: attemptId } });
            if (warnings >= MAX_QUIZ_INTEGRITY_WARNINGS) throw integrityLocked();
            const writeAt = await wallClock(tx);
            if (writeAt >= state.deadline) throw closed();
            if (input.kind === 'submit') return finalize(tx, state, writeAt, { operationId: input.operationId, requestSha: digest });

            if (input.kind === 'integrity') {
                await tx.cheatingEvent.create({ data: { submissionId: attemptId, eventType: input.eventType } });
                const response = { warningCount: warnings + 1, isLocked: warnings + 1 >= MAX_QUIZ_INTEGRITY_WARNINGS };
                await tx.assessmentDeliveryOperation.create({ data: { submissionId: attemptId,
                    operationId: input.operationId, requestSha: digest, response } });
                return response;
            }

            if (input.kind === 'answers') {
                const answers = checkedAnswers(form, input.answers);
                await tx.assessmentDeliveryAnswerRevision.create({ data: {
                    submissionId: attemptId, revision: state.answerRevision + 1, answers, acceptedAt: writeAt,
                } });
                await tx.quizSubmission.update({ where: { id: attemptId }, data: { autoSavedAnswers: answers } });
            }
            const updated = await tx.assessmentDeliveryAttempt.update({ where: { submissionId: attemptId }, data: input.kind === 'takeover'
                ? { writerKeySha: sha256(input.writerKey), writerGeneration: { increment: 1 } }
                : { answerRevision: { increment: 1 } } });
            const response = { answerRevision: updated.answerRevision, writerGeneration: updated.writerGeneration };
            await tx.assessmentDeliveryOperation.create({ data: { submissionId: attemptId, operationId: input.operationId,
                requestSha: digest, response } });
            return response;
        }),
    };
}
